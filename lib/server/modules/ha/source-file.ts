import "server-only";

import { constants, type BigIntStats } from "node:fs";
import { open, readFile, type FileHandle } from "node:fs/promises";
import { manifestPathSegments, type ManifestEntry } from "./replica-manifest";
import { HA_CHUNK_BYTES, type ChunkGate } from "./resource-budget";
import { type inspectManagedRoot, openManagedDirectory } from "./storage-measure";
import { recheckInventoryRoot } from "./source-inventory";
import { stageVerifiedFile, type ReplicaFileDescriptor } from "./verified-file";
import { ClusterStateError } from "./state";

type Root = Awaited<ReturnType<typeof inspectManagedRoot>>;
type FileEntry = Extract<ManifestEntry, { kind: "file" }>;
const fdPath = (handle: FileHandle) => `/proc/self/fd/${handle.fd}`;
const dirFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
// Linux O_PATH is not exported by Node. Inspect an inert descriptor before
// opening for data: never open a substituted device, pipe or symbolic link.
const O_PATH = 0x200000;

async function assertMount(handle: FileHandle, root: Root) {
  const mount = /^mnt_id:\s*(\d+)/m.exec(await readFile(`/proc/self/fdinfo/${handle.fd}`, "utf8"))?.[1];
  if (mount !== root.mountId) throw new ClusterStateError("unsafe-path");
}

async function openSource(root: Root, entry: FileEntry): Promise<FileHandle> {
  const parts = manifestPathSegments(entry.path);
  const name = parts.pop();
  if (!name) throw new ClusterStateError("unsafe-path");
  let parent = await openManagedDirectory(root.path);
  let file: FileHandle | undefined;
  try {
    await assertMount(parent, root);
    if ((await parent.stat({ bigint: true })).ino.toString() !== root.inode) throw new ClusterStateError("conflict", "source-file-conflict");
    for (const part of parts) {
      const next = await open(`${fdPath(parent)}/${part}`, dirFlags);
      try { await assertMount(next, root); } catch (error) { await next.close(); throw error; }
      await parent.close();
      parent = next;
    }
    const candidate = await open(`${fdPath(parent)}/${name}`, O_PATH | constants.O_NOFOLLOW);
    try {
      await assertMount(candidate, root);
      const stat = await candidate.stat({ bigint: true });
      assertMetadata(stat, entry);
      file = await open(fdPath(candidate), constants.O_RDONLY | constants.O_NONBLOCK);
      await assertMount(file, root);
      sameFile(stat, await file.stat({ bigint: true }), entry);
    } finally { await candidate.close(); }
    return file;
  } catch (error) {
    await file?.close();
    throw error;
  } finally { await parent.close(); }
}

function assertMetadata(stat: BigIntStats, entry: FileEntry) {
  if (!stat.isFile() || stat.nlink !== 1n || stat.size !== BigInt(entry.bytes) ||
      (stat.mode & 0o7777n) !== BigInt(entry.mode) || stat.uid !== BigInt(entry.uid) ||
      stat.gid !== BigInt(entry.gid) || stat.mtimeNs !== BigInt(entry.mtimeNs)) {
    throw new ClusterStateError("conflict", "source-file-conflict");
  }
}

function sameFile(before: BigIntStats, after: BigIntStats, entry: FileEntry) {
  assertMetadata(after, entry);
  if (before.dev !== after.dev || before.ino !== after.ino || before.ctimeNs !== after.ctimeNs) {
    throw new ClusterStateError("conflict", "source-file-conflict");
  }
}

type SourceReader = (offset: number, length: number, signal: AbortSignal) => Promise<Buffer>;

/** Call only with a locally inventoried regular file on a quiesced, approved
 * source root. Hold an inert/no-follow descriptor, verify metadata before and
 * after reads, and recheck path identity before returning success. */
export async function withSourceFile<T>(options: {
  root: Root; entry: FileEntry; expected: ReplicaFileDescriptor; signal: AbortSignal;
}, consume: (read: SourceReader) => Promise<T>): Promise<T> {
  const { root, entry, expected, signal } = options;
  signal.throwIfAborted();
  if (entry.bytes !== expected.bytes || entry.sha256 !== expected.sha256) throw new ClusterStateError("invalid");
  const file = await openSource(root, entry);
  try {
    const before = await file.stat({ bigint: true });
    assertMetadata(before, entry);
    let offsetRead = 0;
    const result = await consume(async (offset, length, chunkSignal) => {
      if (!Number.isSafeInteger(length) || length < 1 || length > HA_CHUNK_BYTES ||
          offset !== offsetRead || offset + length > entry.bytes) throw new ClusterStateError("invalid");
      signal.throwIfAborted();
      const buffer = Buffer.alloc(length);
      for (let read = 0; read < length;) {
        chunkSignal.throwIfAborted();
        const { bytesRead } = await file.read(buffer, read, length - read, offset + read);
        if (!bytesRead) throw new ClusterStateError("conflict", "source-file-conflict");
        read += bytesRead;
      }
      sameFile(before, await file.stat({ bigint: true }), entry);
      offsetRead += length;
      return buffer;
    });
    if (offsetRead !== entry.bytes) throw new ClusterStateError("conflict", "source-file-conflict");
    sameFile(before, await file.stat({ bigint: true }), entry);
    const atPath = await openSource(root, entry);
    try { sameFile(before, await atPath.stat({ bigint: true }), entry); }
    finally { await atPath.close(); }
    await recheckInventoryRoot(root);
    signal.throwIfAborted();
    return result;
  } finally { await file.close(); }
}

/** Stage a locally inventoried object. Never activate a workload or grant
 * ownership based on a successful object-level transfer. */
export async function stageSourceFile(options: {
  root: Root; entry: FileEntry; expected: ReplicaFileDescriptor; directory: string;
  gate: ChunkGate; signal: AbortSignal;
}) {
  return withSourceFile(options, readChunk => stageVerifiedFile({
    directory: options.directory, expected: options.expected, gate: options.gate,
    signal: options.signal, readChunk,
  }));
}
