import "server-only";

import { constants } from "node:fs";
import { link, open, opendir, readFile, unlink, type FileHandle } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { type Readable } from "node:stream";
import { z } from "zod";
import {
  ReplicaManifest, parseManifestEntry, manifestScopeSchema,
  type ManifestEntry, type ManifestScope, type ManifestSummary,
} from "./replica-manifest";
import { consumeSourceInventory, recheckInventoryRoot } from "./source-inventory";
import { withSourceFile } from "./source-file";
import { stageVerifiedFile, type ReplicaFileDescriptor } from "./verified-file";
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
      actual.largestFile !== expected.largestFile) throw new ClusterStateError("conflict", "dataset-stream-conflict");
}

function frame(record: Buffer) {
  if (!record.length || record.length > MAX_RECORD) throw new ClusterStateError("invalid");
  const size = Buffer.alloc(4);
  size.writeUInt32BE(record.length);
  return Buffer.concat([size, record]);
}

/** Per-dataset transfer economics: logical file bytes split into bytes that
 * actually crossed the network (`transferred*`) and unchanged bytes reused
 * from the receiver's previous verified checkpoint (`reused*`). */
export type DatasetTransferStats = {
  reusedFiles: number; reusedBytes: number;
  transferredFiles: number; transferredBytes: number;
};
function emptyStats(): DatasetTransferStats {
  return { reusedFiles: 0, reusedBytes: 0, transferredFiles: 0, transferredBytes: 0 };
}

/** Segment-wise byte order, mirroring ReplicaManifest's stream order (plain
 * string order differs, e.g. "a/b" precedes "a-b"). Both manifests are
 * validated in this order, so reuse matching is a streaming merge-join with
 * O(path depth) memory, never a whole-tree map. */
function comparePaths(a: string, b: string): number {
  const left = a === "" ? [] : a.split("/");
  const right = b === "" ? [] : b.split("/");
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const order = Buffer.compare(Buffer.from(left[i]), Buffer.from(right[i]));
    if (order !== 0) return order;
  }
  return left.length - right.length;
}

/**
 * Streaming reader for the receiver's previous-checkpoint manifest
 * (manifest.ndjson from its committed staging, uploaded to the sender or
 * read locally by the receiver). Every entry is re-validated through
 * ReplicaManifest (canonical paths, strict stream order, root first), lines
 * and total size are bounded by the dataset spool cap, and `finish()` must
 * drain and validate the whole manifest: a missing, truncated or corrupt
 * previous manifest fails closed instead of silently degrading to a full
 * transfer or, worse, reusing unverified bytes. The manifest carries no
 * checkpoint binding of its own; reuse integrity comes from matching
 * path+size+sha256 against the new signed manifest and hash-verifying the
 * copied object, so a wrong previous manifest can only cause failure.
 */
class PreviousManifest {
  private readonly iterator: AsyncIterator<Buffer>;
  private readonly builder: ReplicaManifest;
  private tail = Buffer.alloc(0);
  private total = 0;
  private ended = false;
  private current: ManifestEntry | null | undefined;

  constructor(
    source: AsyncIterable<Buffer>,
    scope: ManifestScope,
    private readonly maxBytes: number,
    private readonly signal: AbortSignal,
  ) {
    this.iterator = source[Symbol.asyncIterator]();
    this.builder = new ReplicaManifest(scope);
  }

  private async readLine(): Promise<Buffer | null> {
    for (;;) {
      const newline = this.tail.indexOf(10);
      if (newline >= 0) {
        const line = this.tail.subarray(0, newline);
        this.tail = this.tail.subarray(newline + 1);
        if (!line.length || line.length > MAX_RECORD) throw new ClusterStateError("invalid");
        return Buffer.from(line);
      }
      if (this.tail.length > MAX_RECORD) throw new ClusterStateError("invalid");
      if (this.ended) {
        if (this.tail.length) throw new ClusterStateError("invalid");
        return null;
      }
      this.signal.throwIfAborted();
      const result = await this.iterator.next();
      this.signal.throwIfAborted();
      if (result.done) { this.ended = true; continue; }
      const chunk = result.value;
      if (!Buffer.isBuffer(chunk) || !chunk.length || chunk.length > 1024 * 1024) {
        throw new ClusterStateError("invalid");
      }
      this.total += chunk.length;
      if (this.total > this.maxBytes) throw new ClusterStateError("conflict", "dataset-stream-conflict");
      this.tail = this.tail.length ? Buffer.concat([this.tail, chunk]) : Buffer.from(chunk);
    }
  }

  private async peek(): Promise<ManifestEntry | null> {
    if (this.current !== undefined) return this.current;
    const line = await this.readLine();
    if (line === null) { this.current = null; return null; }
    let raw: unknown;
    try { raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(line)); }
    catch { throw new ClusterStateError("invalid"); }
    const entry = parseManifestEntry(raw);
    this.builder.append(entry);
    this.current = entry;
    return entry;
  }

  /** True when the previous manifest holds this exact file content at this
   * exact path. Advances past previous entries the new manifest no longer
   * has (deleted/renamed files simply stop being reused). */
  async match(entry: ManifestEntry): Promise<boolean> {
    let previous = await this.peek();
    while (previous && comparePaths(previous.path, entry.path) < 0) {
      this.current = undefined;
      previous = await this.peek();
    }
    return previous !== null && entry.kind === "file" && previous.kind === "file" &&
      previous.path === entry.path && previous.bytes === entry.bytes &&
      previous.sha256 === entry.sha256;
  }

  /** Drain and validate the remainder; a corrupt tail fails the transfer. */
  async finish(): Promise<void> {
    while (await this.peek()) this.current = undefined;
    this.builder.finish();
  }

  async close(): Promise<void> {
    await this.iterator.return?.().catch(() => undefined);
  }
}

/** The anchored previous-staging directory must still be the inspected,
 * private, own-uid root; a replaced directory fails closed. */
async function assertPreviousRoot(previous: Root, anchor: FileHandle): Promise<void> {
  const rootStat = await anchor.stat({ bigint: true });
  const mount = /^mnt_id:\s*(\d+)/m.exec(await readFile(`/proc/self/fdinfo/${anchor.fd}`, "utf8"))?.[1];
  if (mount !== previous.mountId || rootStat.ino.toString() !== previous.inode ||
      (rootStat.mode & 0o077n) ||
      (process.getuid && rootStat.uid !== BigInt(process.getuid()))) {
    throw new ClusterStateError("unsafe-path");
  }
}

/** Descriptor-anchored stream of a previous staging directory's manifest.
 * Missing/unreadable manifest or a replaced/non-private directory throws:
 * when a previous checkpoint is expected, reuse never guesses. */
async function* previousManifestBytes(
  previous: Root, maxBytes: number, signal: AbortSignal,
): AsyncGenerator<Buffer> {
  await recheckInventoryRoot(previous);
  const anchor = await openManagedDirectory(previous.path);
  let file: FileHandle | undefined;
  try {
    await assertPreviousRoot(previous, anchor);
    const location = `/proc/self/fd/${anchor.fd}/manifest.ndjson`;
    file = await open(location, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const before = await file.stat({ bigint: true });
    if (!before.isFile() || before.nlink !== 1n || (before.mode & 0o777n) !== 0o600n ||
        (process.getuid && before.uid !== BigInt(process.getuid())) ||
        before.size < 1n || before.size > BigInt(maxBytes)) {
      throw new ClusterStateError("conflict", "dataset-stream-conflict");
    }
    let offset = 0;
    while (offset < Number(before.size)) {
      signal.throwIfAborted();
      const buffer = Buffer.alloc(Math.min(64 * 1024, Number(before.size) - offset));
      const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
      if (!bytesRead) throw new ClusterStateError("conflict", "dataset-stream-conflict");
      offset += bytesRead;
      yield buffer.subarray(0, bytesRead);
    }
    const after = await file.stat({ bigint: true });
    if (after.dev !== before.dev || after.ino !== before.ino ||
        after.size !== before.size || after.mtimeNs !== before.mtimeNs ||
        after.ctimeNs !== before.ctimeNs) throw new ClusterStateError("conflict", "dataset-stream-conflict");
    await recheckInventoryRoot(previous);
  } finally {
    await file?.close().catch(() => undefined);
    await anchor.close().catch(() => undefined);
  }
}

/** Copy one unchanged object from the previous verified staging into the new
 * staging. The object filename is stable per dataset+path, and
 * stageVerifiedFile hash-verifies every copied byte against the new signed
 * manifest descriptor, so a missing/corrupt/substituted previous object
 * fails closed. A local copy (not a hardlink) preserves the staged-object
 * invariants (private 0600, single link) that materialization re-checks;
 * the saving is network transfer and source reads, not receiver disk writes.
 * The copy is deliberately not paced by the network replication gate — no
 * network bytes move, capacity was pre-checked for the full dataset, and
 * chunks stay bounded and abort-aware. */
async function copyReusedFile(options: {
  previous: Root; directory: Root; descriptor: ReplicaFileDescriptor; signal: AbortSignal;
}): Promise<void> {
  const { previous, directory, descriptor, signal } = options;
  await recheckInventoryRoot(previous);
  const anchor = await openManagedDirectory(previous.path);
  let file: FileHandle | undefined;
  try {
    await assertPreviousRoot(previous, anchor);
    const location = `/proc/self/fd/${anchor.fd}/file-${descriptor.id}`;
    file = await open(location, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const source = file;
    const before = await source.stat({ bigint: true });
    if (!before.isFile() || before.nlink !== 1n || (before.mode & 0o777n) !== 0o600n ||
        (process.getuid && before.uid !== BigInt(process.getuid())) ||
        before.size !== BigInt(descriptor.bytes)) {
      throw new ClusterStateError("conflict", "dataset-stream-conflict");
    }
    const localGate: ChunkGate = {
      chunk: async (bytes, work) => {
        if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > HA_CHUNK_BYTES) {
          throw new ClusterStateError("invalid");
        }
        signal.throwIfAborted();
        const result = await work(signal);
        signal.throwIfAborted();
        return result;
      },
    };
    await stageVerifiedFile({
      directory: directory.path, directoryIdentity: directory,
      expected: descriptor, gate: localGate, signal,
      readChunk: async (offset, length, chunkSignal) => {
        chunkSignal.throwIfAborted();
        const buffer = Buffer.alloc(length);
        let read = 0;
        while (read < length) {
          const { bytesRead } = await source.read(buffer, read, length - read, offset + read);
          if (!bytesRead) throw new ClusterStateError("conflict", "dataset-stream-conflict");
          read += bytesRead;
        }
        return buffer;
      },
    });
    const after = await source.stat({ bigint: true });
    if (after.dev !== before.dev || after.ino !== before.ino ||
        after.size !== before.size || after.mode !== before.mode ||
        after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs ||
        after.nlink !== 1n) throw new ClusterStateError("conflict", "dataset-stream-conflict");
    await recheckInventoryRoot(previous);
  } finally {
    await file?.close().catch(() => undefined);
    await anchor.close().catch(() => undefined);
  }
}

/** Sequential framed source: each bounded manifest record followed by exactly
 * that object's raw bytes. Only a complete matching manifest emits EOF.
 * Writer awaits real backpressure; source is an approved quiesced snapshot.
 *
 * Incremental mode (`previousManifest` supplied by the receiver, which owns
 * the previous verified checkpoint): after each file record a 4-byte tag
 * follows — 0 = unchanged, reuse the receiver's previous object, no bytes
 * sent and the source file is not even read; 1 = inline bytes follow.
 * Without `previousManifest` the stream is byte-for-byte the legacy format,
 * so an older receiver still gets a full transfer. The previous manifest is
 * merge-joined in stream order and fully validated before EOF is emitted;
 * the caller must pump it concurrently with the response (full duplex). */
export async function sendDataset(options: {
  root: Root; spool: Root; offer: DatasetOffer; gate: ChunkGate; signal: AbortSignal;
  write: (bytes: Buffer, signal: AbortSignal) => Promise<void>;
  previousManifest?: AsyncIterable<Buffer>;
  onStats?: (stats: DatasetTransferStats) => void;
}) {
  const { root, spool, gate, signal, write } = options;
  const offer = validateDatasetOffer(options.offer);
  await recheckInventoryRoot(root);
  const previous = options.previousManifest
    ? new PreviousManifest(options.previousManifest, offer.scope, offer.maxSpoolBytes, signal)
    : null;
  const stats = emptyStats();
  try {
    const summary = await consumeSourceInventory({ spool, scope: offer.scope, signal,
      maxSpoolBytes: offer.maxSpoolBytes,
      onEntry: async (entry, descriptor) => {
        const data = frame(Buffer.from(JSON.stringify(entry), "utf8"));
        await gate.chunk(data.length, chunkSignal => write(data, chunkSignal));
        if (!descriptor || entry.kind !== "file") return;
        if (previous) {
          const reused = await previous.match(entry);
          const tag = Buffer.alloc(4);
          tag.writeUInt32BE(reused ? 0 : 1);
          await gate.chunk(4, chunkSignal => write(tag, chunkSignal));
          if (reused) {
            stats.reusedFiles++;
            stats.reusedBytes += descriptor.bytes;
            options.onStats?.(stats);
            return;
          }
        }
        await withSourceFile({ root, entry, expected: descriptor, signal }, async read => {
          for (let offset = 0; offset < descriptor.bytes;) {
            const length = Math.min(HA_CHUNK_BYTES, descriptor.bytes - offset);
            await gate.chunk(length, async chunkSignal => write(await read(offset, length, chunkSignal), chunkSignal));
            offset += length;
            // Real per-chunk progress: percent must move during a large
            // file, not jump 0% -> 100% at the end.
            stats.transferredBytes += length;
            options.onStats?.(stats);
          }
        });
        stats.transferredFiles++;
        options.onStats?.(stats);
      },
    });
    assertSummary(summary, offer.summary);
    // A corrupt/truncated previous-manifest tail must fail the transfer
    // before EOF, never after the receiver has committed to the stream.
    if (previous) await previous.finish();
    await recheckInventoryRoot(root);
    await gate.chunk(4, chunkSignal => write(Buffer.alloc(4), chunkSignal));
    signal.throwIfAborted();
    options.onStats?.(stats);
    return summary;
  } finally {
    await previous?.close();
  }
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
      if (this.offset === this.chunk.length && !await this.next(signal)) throw new ClusterStateError("conflict", "dataset-stream-conflict");
      const n = Math.min(length - written, this.chunk.length - this.offset);
      this.chunk.copy(value, written, this.offset, this.offset + n);
      this.offset += n;
      written += n;
    }
    return value;
  }

  async end(signal: AbortSignal) {
    if (this.offset !== this.chunk.length || await this.next(signal)) throw new ClusterStateError("conflict", "dataset-stream-conflict");
  }
}

/** Ingest actual bytes into private checkpoint staging only. The caller's
 * offer and scope are bound to an admitted checkpoint; a dataset result is
 * not a complete/signed checkpoint or a database restore authorization.
 * Manifest is retained for later metadata restoration and revalidation.
 */
export async function receiveDataset(options: {
  stream: Readable; directory: Root; offer: DatasetOffer; gate: ChunkGate; signal: AbortSignal;
  /** Committed previous checkpoint staging for this dataset. When supplied
   * the stream must be in incremental mode (per-file reuse/inline tag) and
   * a missing/corrupt previous manifest or object fails closed. */
  previousDirectory?: Root;
  onStats?: (stats: DatasetTransferStats) => void;
}) {
  const { stream, directory, gate, signal } = options;
  const offer = validateDatasetOffer(options.offer);
  if (options.previousDirectory &&
      options.previousDirectory.path === directory.path) throw new ClusterStateError("conflict", "dataset-stream-conflict");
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
    try { if (await entries.read()) throw new ClusterStateError("conflict", "dataset-stream-conflict"); }
    finally { await entries.close(); }
    file = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    created = true;
    const stats = emptyStats();
    const summary = await receiveEntries(new ExactReader(stream), file, directory, offer, gate, signal,
      options.previousDirectory, stats, options.onStats);
    options.onStats?.(stats);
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

async function stageInlineFile(reader: ExactReader, directory: Root,
  descriptor: ReplicaFileDescriptor, gate: ChunkGate, signal: AbortSignal,
  stats: DatasetTransferStats, onStats?: (stats: DatasetTransferStats) => void) {
  await stageVerifiedFile({
    directory: directory.path, directoryIdentity: directory,
    expected: descriptor, gate, signal,
    readChunk: async (_offset, n, s) => {
      const chunk = await reader.read(n, s);
      stats.transferredBytes += chunk.length;
      onStats?.(stats);
      return chunk;
    },
  });
  stats.transferredFiles++;
  onStats?.(stats);
}

async function receiveEntries(reader: ExactReader, file: FileHandle, directory: Root,
  offer: DatasetOffer, gate: ChunkGate, signal: AbortSignal,
  previousDirectory: Root | undefined, stats: DatasetTransferStats,
  onStats?: (stats: DatasetTransferStats) => void) {
  const builder = new ReplicaManifest(offer.scope, offer.summary.entries);
  const previous = previousDirectory
    ? new PreviousManifest(
        previousManifestBytes(previousDirectory, offer.maxSpoolBytes, signal),
        offer.scope, offer.maxSpoolBytes, signal)
    : null;
  let spoolBytes = 0, bytes = 0, files = 0;
  try {
  for (;;) {
    const length = (await gate.chunk(4, s => reader.read(4, s))).readUInt32BE();
    if (!length) break;
    if (length > MAX_RECORD || spoolBytes + length + 1 > offer.maxSpoolBytes) throw new ClusterStateError("conflict", "dataset-stream-conflict");
    const record = await gate.chunk(length, s => reader.read(length, s));
    let raw: unknown;
    try { raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(record)); }
    catch { throw new ClusterStateError("invalid"); }
    const entry = parseManifestEntry(raw);
    const descriptor = builder.append(entry);
    const line = Buffer.from(JSON.stringify(entry) + "\n", "utf8");
    spoolBytes += line.length;
    if (spoolBytes > offer.maxSpoolBytes) throw new ClusterStateError("invalid");
    if (descriptor && entry.kind === "file") {
      bytes += descriptor.bytes;
      files++;
      if (!Number.isSafeInteger(bytes) || bytes > offer.summary.bytes ||
          files > offer.summary.files || descriptor.bytes > offer.summary.largestFile) throw new ClusterStateError("conflict", "dataset-stream-conflict");
      if (previous && previousDirectory) {
        // Incremental mode: the sender's tag is never trusted on its own —
        // reuse requires this node's own previous manifest to hold the
        // exact same path+size+sha256, and the copied object is then
        // hash-verified against the new manifest descriptor.
        const tag = (await gate.chunk(4, s => reader.read(4, s))).readUInt32BE();
        const reusable = await previous.match(entry);
        if (tag === 0) {
          if (!reusable) throw new ClusterStateError("conflict", "dataset-stream-conflict");
          await copyReusedFile({ previous: previousDirectory, directory, descriptor, signal });
          stats.reusedFiles++;
          stats.reusedBytes += descriptor.bytes;
          onStats?.(stats);
        } else if (tag === 1) {
          await stageInlineFile(reader, directory, descriptor, gate, signal, stats, onStats);
        } else {
          throw new ClusterStateError("invalid");
        }
      } else {
        await stageInlineFile(reader, directory, descriptor, gate, signal, stats, onStats);
      }
    }
    await file.writeFile(line);
  }
  await reader.end(signal);
  const summary = builder.finish();
  assertSummary(summary, offer.summary);
  // Validate the whole previous manifest before the new manifest is
  // published; a corrupt previous tail fails closed.
  if (previous) await previous.finish();
  return summary;
  } finally {
    await previous?.close();
  }
}
