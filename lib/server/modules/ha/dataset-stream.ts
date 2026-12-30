import "server-only";

import { constants } from "node:fs";
import { link, open, opendir, readFile, unlink, type FileHandle } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { type Readable } from "node:stream";
import { z } from "zod";
import { ReplicaManifest, parseManifestEntry, manifestScopeSchema, type ManifestScope, type ManifestSummary } from "./replica-manifest";
import { consumeSourceInventory, recheckInventoryRoot } from "./source-inventory";
import { withSourceFile } from "./source-file";
import { stageVerifiedFile } from "./verified-file";
import { HA_CHUNK_BYTES, type ChunkGate } from "./resource-budget";
import { type inspectManagedRoot, openManagedDirectory } from "./storage-measure";
import { ClusterStateError } from "./state";

const MAX_RECORD = 16 * 1024;
const MAX_SPOOL = 256 * 1024 * 1024;
type Root = Awaited<ReturnType<typeof inspectManagedRoot>>;
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const summarySchema = z.strictObject({
  digest: z.string().regex(/^[a-f0-9]{64}$/), entries: count.min(1).max(10_000_000),
  files: count, bytes: count, largestFile: count,
}).refine(s => s.files < s.entries && s.largestFile <= s.bytes &&
  BigInt(s.bytes) <= BigInt(s.files) * BigInt(s.largestFile));

export type DatasetOffer = { scope: ManifestScope; summary: ManifestSummary; maxSpoolBytes: number };
export function validateDatasetOffer(input: DatasetOffer): DatasetOffer {
  const result = z.strictObject({ scope: manifestScopeSchema, summary: summarySchema,
    maxSpoolBytes: z.number().int().min(1).max(MAX_SPOOL) }).safeParse(input);
  if (!result.success) throw new ClusterStateError("invalid");
  return result.data;
}

function assertSummary(actual: ManifestSummary, expected: ManifestSummary) {
  if (actual.digest !== expected.digest || actual.entries !== expected.entries ||
      actual.files !== expected.files || actual.bytes !== expected.bytes ||
      actual.largestFile !== expected.largestFile) throw new ClusterStateError("conflict");
}

function frame(record: Buffer) {
  if (!record.length || record.length > MAX_RECORD) throw new ClusterStateError("invalid");
  const size = Buffer.alloc(4);
  size.writeUInt32BE(record.length);
  return Buffer.concat([size, record]);
}

/** Sequential framed source: each bounded manifest record followed by exactly
 * that object's raw bytes. Only a complete matching manifest emits EOF.
 * Writer awaits real backpressure; source is an approved quiesced snapshot.
 */
export async function sendDataset(options: {
  root: Root; spool: Root; offer: DatasetOffer; gate: ChunkGate; signal: AbortSignal;
  write: (bytes: Buffer, signal: AbortSignal) => Promise<void>;
}) {
  const { root, spool, gate, signal, write } = options;
  const offer = validateDatasetOffer(options.offer);
  await recheckInventoryRoot(root);
  const summary = await consumeSourceInventory({ spool, scope: offer.scope, signal,
    maxSpoolBytes: offer.maxSpoolBytes,
    onEntry: async (entry, descriptor) => {
      const data = frame(Buffer.from(JSON.stringify(entry), "utf8"));
      await gate.chunk(data.length, chunkSignal => write(data, chunkSignal));
      if (!descriptor || entry.kind !== "file") return;
      await withSourceFile({ root, entry, expected: descriptor, signal }, async read => {
        for (let offset = 0; offset < descriptor.bytes;) {
          const length = Math.min(HA_CHUNK_BYTES, descriptor.bytes - offset);
          await gate.chunk(length, async chunkSignal => write(await read(offset, length, chunkSignal), chunkSignal));
          offset += length;
        }
      });
    },
  });
  assertSummary(summary, offer.summary);
  await recheckInventoryRoot(root);
  await gate.chunk(4, chunkSignal => write(Buffer.alloc(4), chunkSignal));
  signal.throwIfAborted();
  return summary;
}

/** Exact-length consumption of Node socket chunks, one bounded read at a
 * time. No buffering of whole files or unbounded network frames. */
class ExactReader {
  private chunk: Buffer = Buffer.alloc(0);
  private offset = 0;
  private readonly iterator: AsyncIterator<unknown>;
  constructor(stream: Readable) { this.iterator = stream[Symbol.asyncIterator](); }

  private async next(signal: AbortSignal) {
    signal.throwIfAborted();
    const result = await this.iterator.next();
    signal.throwIfAborted();
    if (result.done) return false;
    if (!Buffer.isBuffer(result.value) || !result.value.length || result.value.length > HA_CHUNK_BYTES) {
      throw new ClusterStateError("invalid");
    }
    this.chunk = result.value;
    this.offset = 0;
    return true;
  }

  async read(length: number, signal: AbortSignal): Promise<Buffer> {
    if (!Number.isSafeInteger(length) || length < 1 || length > HA_CHUNK_BYTES) throw new ClusterStateError("invalid");
    const value = Buffer.alloc(length);
    let written = 0;
    while (written < length) {
      if (this.offset === this.chunk.length && !await this.next(signal)) throw new ClusterStateError("conflict");
      const n = Math.min(length - written, this.chunk.length - this.offset);
      this.chunk.copy(value, written, this.offset, this.offset + n);
      this.offset += n;
      written += n;
    }
    return value;
  }

  async end(signal: AbortSignal) {
    if (this.offset !== this.chunk.length || await this.next(signal)) throw new ClusterStateError("conflict");
  }
}

/** Ingest actual bytes into private checkpoint staging only. The caller's
 * offer and scope are bound to an admitted checkpoint; a dataset result is
 * not a complete/signed checkpoint or a database restore authorization.
 * Manifest is retained for later metadata restoration and revalidation.
 */
export async function receiveDataset(options: {
  stream: Readable; directory: Root; offer: DatasetOffer; gate: ChunkGate; signal: AbortSignal;
}) {
  const { stream, directory, gate, signal } = options;
  const offer = validateDatasetOffer(options.offer);
  await recheckInventoryRoot(directory);
  const anchor = await openManagedDirectory(directory.path);
  const folder = `/proc/self/fd/${anchor.fd}`;
  const temp = `${folder}/.manifest-${randomUUID()}.part`;
  let file: FileHandle | undefined;
  let created = false;
  try {
    const rootStat = await anchor.stat({ bigint: true });
    const mount = /^mnt_id:\s*(\d+)/m.exec(await readFile(`/proc/self/fdinfo/${anchor.fd}`, "utf8"))?.[1];
    if (mount !== directory.mountId || rootStat.ino.toString() !== directory.inode || (rootStat.mode & 0o077n) ||
        (process.getuid && rootStat.uid !== BigInt(process.getuid()))) throw new ClusterStateError("unsafe-path");
    // A failed attempt may leave verified objects. Never silently mix them
    // with a new attempt: recovery needs a separate explicit journal path.
    const entries = await opendir(folder);
    try { if (await entries.read()) throw new ClusterStateError("conflict"); }
    finally { await entries.close(); }
    file = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    created = true;
    const summary = await receiveEntries(new ExactReader(stream), file, directory, offer, gate, signal);
    await file.sync();
    await recheckInventoryRoot(directory);
    signal.throwIfAborted();
    await link(temp, `${folder}/manifest.ndjson`);
    await unlink(temp);
    created = false;
    await anchor.sync();
    await recheckInventoryRoot(directory);
    signal.throwIfAborted();
    return summary;
  } finally {
    try {
      await file?.close();
      if (created) await unlink(temp);
    } finally { await anchor.close(); }
  }
}

async function receiveEntries(reader: ExactReader, file: FileHandle, directory: Root,
  offer: DatasetOffer, gate: ChunkGate, signal: AbortSignal) {
  const builder = new ReplicaManifest(offer.scope, offer.summary.entries);
  let spoolBytes = 0, bytes = 0, files = 0;
  for (;;) {
    const length = (await gate.chunk(4, s => reader.read(4, s))).readUInt32BE();
    if (!length) break;
    if (length > MAX_RECORD || spoolBytes + length + 1 > offer.maxSpoolBytes) throw new ClusterStateError("conflict");
    const record = await gate.chunk(length, s => reader.read(length, s));
    let raw: unknown;
    try { raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(record)); }
    catch { throw new ClusterStateError("invalid"); }
    const entry = parseManifestEntry(raw);
    const descriptor = builder.append(entry);
    const line = Buffer.from(JSON.stringify(entry) + "\n", "utf8");
    spoolBytes += line.length;
    if (spoolBytes > offer.maxSpoolBytes) throw new ClusterStateError("invalid");
    if (descriptor) {
      bytes += descriptor.bytes;
      files++;
      if (!Number.isSafeInteger(bytes) || bytes > offer.summary.bytes ||
          files > offer.summary.files || descriptor.bytes > offer.summary.largestFile) throw new ClusterStateError("conflict");
      await stageVerifiedFile({ directory: directory.path, directoryIdentity: directory, expected: descriptor, gate, signal,
        readChunk: (_offset, n, s) => reader.read(n, s),
      });
    }
    await file.writeFile(line);
  }
  await reader.end(signal);
  const summary = builder.finish();
  assertSummary(summary, offer.summary);
  return summary;
}
