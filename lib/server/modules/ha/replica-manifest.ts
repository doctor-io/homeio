import "server-only";

import { createHash } from "node:crypto";
import { z } from "zod";
import type { ReplicaFileDescriptor } from "./verified-file";
import { ClusterStateError } from "./state";

const id = z.uuid().refine(value => value === value.toLowerCase());
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const checkpointScopeBase = z.strictObject({
  version: z.literal(1),
  clusterId: id,
  generation: count.positive(),
  sourceNodeId: id,
  targetNodeId: id,
  checkpointId: id,
  previousCheckpointDigest: digest.nullable(),
  planDigest: digest,
});
export const checkpointScopeSchema = checkpointScopeBase.refine(scope => scope.sourceNodeId !== scope.targetNodeId);
export const manifestScopeSchema = checkpointScopeBase.extend({
  datasetId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/),
}).refine(scope => scope.sourceNodeId !== scope.targetNodeId);

const metadata = z.strictObject({
  path: z.string().max(4096),
  // Special modes, links, ACLs and xattrs need a separately validated adapter.
  mode: z.number().int().min(0).max(0o7777),
  uid: z.number().int().min(0).max(0xfffffffe),
  gid: z.number().int().min(0).max(0xfffffffe),
  mtimeNs: z.string().refine(value => {
    if (!/^(0|-?[1-9][0-9]{0,18})$/.test(value)) return false;
    const time = BigInt(value);
    return time >= -(2n ** 63n) && time < 2n ** 63n;
  }),
});
const entrySchema = z.discriminatedUnion("kind", [
  // Setgid/sticky directories are normal shared-folder modes; setuid/
  // setgid files are never replicated.
  metadata.extend({ kind: z.literal("directory") }),
  metadata.extend({ kind: z.literal("file"), bytes: count, sha256: digest })
    .refine(entry => (entry.mode & 0o6000) === 0),
]);
export type ManifestEntry = z.infer<typeof entrySchema>;
type Entry = ManifestEntry;
export type ManifestScope = z.infer<typeof manifestScopeSchema>;
export type CheckpointScope = z.infer<typeof checkpointScopeSchema>;
export type ManifestSummary = {
  digest: string;
  entries: number;
  files: number;
  bytes: number;
  largestFile: number;
};

export function parseManifestEntry(input: unknown): ManifestEntry {
  return parse(entrySchema, input);
}

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new ClusterStateError("invalid");
  return result.data;
}

/** Only a dataset-relative, canonical Linux path. No normalization that could
 * silently alias another filename. A root directory is represented by "". */
export function manifestPathSegments(path: string): string[] {
  if (path === "") return [];
  const segments = path.split("/");
  if (Buffer.byteLength(path) > 4096 || segments.length > 64 ||
      segments.some(part => !part || part === "." || part === ".." ||
        Buffer.byteLength(part) > 255 || Buffer.from(part).toString("utf8") !== part ||
        /[\\\x00-\x1f\x7f]/.test(part))) {
    throw new ClusterStateError("unsafe-path");
  }
  return segments;
}

/** Segment-wise byte order gives a deterministic depth-first stream; unlike
 * raw full-path sorting, all children of a directory remain contiguous. */
function compare(a: readonly string[], b: readonly string[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const order = Buffer.compare(Buffer.from(a[i]), Buffer.from(b[i]));
    if (order !== 0) return order;
  }
  return a.length - b.length;
}

function objectId(datasetId: string, path: string): string {
  // Stable dataset-relative UUIDv8 (122 hash bits), independent of content.
  // Each checkpoint has a separate private staging directory. A changed file
  // cannot overwrite the object from an older checkpoint.
  const bytes = createHash("sha256").update(JSON.stringify(["homeio-ha-object-v1", datasetId, path])).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

function entryEncoding(entry: Entry): string {
  const prefix = [entry.kind, entry.path, entry.mode, entry.uid, entry.gid, entry.mtimeNs];
  return JSON.stringify(entry.kind === "file" ? [...prefix, entry.bytes, entry.sha256] : prefix) + "\n";
}

/** Streaming manifest validation. O(path depth) working memory; no large array
 * of filenames, per-path hash map or whole-tree content buffer. A rejected
 * entry poisons the stream rather than allowing it to be silently skipped.
 * The caller must enforce source quiescence, safe enumeration and actual
 * filesystem semantics, and bind the final digest to an authenticated receipt.
 * Unsupported metadata/file types must block at the source collector. */
export class ReplicaManifest {
  readonly scope: ManifestScope;
  private readonly hash = createHash("sha256");
  private parents: string[][] = [];
  private previous: string[] | null = null;
  private entries = 0;
  private files = 0;
  private bytes = 0;
  private largestFile = 0;
  private ended = false;
  private failed = false;

  constructor(scope: unknown, private readonly maxEntries = 10_000_000) {
    this.scope = Object.freeze(parse(manifestScopeSchema, scope));
    if (!Number.isSafeInteger(maxEntries) || maxEntries < 1 || maxEntries > 10_000_000) {
      throw new ClusterStateError("invalid");
    }
    const s = this.scope;
    this.hash.update(JSON.stringify(["homeio-ha-manifest-v1", s.clusterId, s.generation,
      s.sourceNodeId, s.targetNodeId, s.checkpointId, s.previousCheckpointDigest, s.planDigest, s.datasetId]) + "\n");
  }

  append(input: unknown): ReplicaFileDescriptor | null {
    if (this.failed || this.ended) throw new ClusterStateError("conflict", "replica-manifest-conflict");
    try {
      const entry = parse(entrySchema, input);
      const segments = manifestPathSegments(entry.path);
      this.validateOrder(entry, segments);
      if (this.entries >= this.maxEntries) throw new ClusterStateError("invalid");
      if (entry.kind === "file" && !Number.isSafeInteger(this.bytes + entry.bytes)) {
        throw new ClusterStateError("invalid");
      }
      this.entries++;
      this.previous = segments;
      this.hash.update(entryEncoding(entry));
      if (entry.kind === "directory") {
        this.parents.push(segments);
        return null;
      }
      this.files++;
      this.bytes += entry.bytes;
      this.largestFile = Math.max(this.largestFile, entry.bytes);
      return { id: objectId(this.scope.datasetId, entry.path), bytes: entry.bytes, sha256: entry.sha256 };
    } catch (error) {
      this.failed = true;
      throw error;
    }
  }

  private validateOrder(entry: Entry, segments: string[]) {
    if (!this.previous) {
      if (entry.kind !== "directory" || segments.length !== 0) throw new ClusterStateError("conflict", "replica-manifest-conflict");
      return;
    }
    if (compare(this.previous, segments) >= 0) throw new ClusterStateError("conflict", "replica-manifest-conflict");
    const parent = segments.slice(0, -1);
    while (this.parents.length && compare(this.parents[this.parents.length - 1], parent) !== 0) {
      this.parents.pop();
    }
    if (!this.parents.length) throw new ClusterStateError("conflict", "replica-manifest-conflict");
  }

  finish(): ManifestSummary {
    if (this.failed || this.ended || !this.entries) throw new ClusterStateError("conflict", "replica-manifest-conflict");
    this.ended = true;
    this.hash.update(JSON.stringify(["end", this.entries, this.files, this.bytes, this.largestFile]) + "\n");
    return { digest: this.hash.digest("hex"), entries: this.entries, files: this.files, bytes: this.bytes, largestFile: this.largestFile };
  }
}
