import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, open, readFile, unlink, type FileHandle } from "node:fs/promises";
import { z } from "zod";
import { openManagedDirectory } from "./storage-measure";
import { HA_CHUNK_BYTES, type ChunkGate } from "./resource-budget";
import { ClusterStateError } from "./state";

const descriptor = z.strictObject({
  id: z.uuid(),
  bytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
export type ReplicaFileDescriptor = z.infer<typeof descriptor>;
type ReadChunk = (offset: number, bytes: number, signal: AbortSignal) => Promise<Uint8Array>;

async function writeAll(file: FileHandle, buffer: Buffer, offset: number, signal: AbortSignal) {
  let written = 0;
  while (written < buffer.length) {
    signal.throwIfAborted();
    const result = await file.write(buffer, written, buffer.length - written, offset + written);
    if (result.bytesWritten <= 0) throw new ClusterStateError("conflict", "verified-file-conflict");
    written += result.bytesWritten;
  }
}

function parseDescriptor(value: unknown): ReplicaFileDescriptor {
  const parsed = descriptor.safeParse(value);
  if (!parsed.success) throw new ClusterStateError("invalid");
  return parsed.data;
}

type DirectoryIdentity = { inode: string; mountId: string };
async function privateDirectory(path: string, expected?: DirectoryIdentity): Promise<FileHandle> {
  const directory = await openManagedDirectory(path);
  try {
    const stat = await directory.stat();
    if ((stat.mode & 0o077) !== 0 || (process.getuid && stat.uid !== process.getuid())) {
      throw new ClusterStateError("unsafe-path");
    }
    if (expected) {
      const big = await directory.stat({ bigint: true });
      const mount = /^mnt_id:\s*(\d+)/m.exec(await readFile(`/proc/self/fdinfo/${directory.fd}`, "utf8"))?.[1];
      if (big.ino.toString() !== expected.inode || mount !== expected.mountId) throw new ClusterStateError("conflict", "verified-file-conflict");
    }
    return directory;
  } catch (error) {
    await directory.close();
    throw error;
  }
}

async function confirmDirectory(path: string, original: FileHandle) {
  const check = await privateDirectory(path);
  try {
    const [before, after] = await Promise.all([original.stat({ bigint: true }), check.stat({ bigint: true })]);
    if (before.dev !== after.dev || before.ino !== after.ino) throw new ClusterStateError("conflict", "verified-file-conflict");
  } finally { await check.close(); }
}

function missing(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

/**
 * Receive one exact manifest object into an already approved, private,
 * host-local replica staging directory on the intended filesystem.
 * No arbitrary peer path, live tree modification, replacement or promotion.
 * The coordinator must authenticate the descriptor and reader, lock the
 * complete checkpoint, verify filesystem identity, account space and retain
 * the previous consistent checkpoint until the new one is committed.
 */
export async function stageVerifiedFile(options: {
  directory: string;
  directoryIdentity?: DirectoryIdentity;
  expected: ReplicaFileDescriptor;
  gate: ChunkGate;
  readChunk: ReadChunk;
  signal: AbortSignal;
}): Promise<{ id: string; bytes: number; sha256: string }> {
  const expected = parseDescriptor(options.expected);
  options.signal.throwIfAborted();
  const directory = await privateDirectory(options.directory, options.directoryIdentity);
  const root = `/proc/self/fd/${directory.fd}`;
  const temporary = `${root}/.ha-${randomUUID()}.part`;
  const final = `${root}/file-${expected.id}`;
  let file: FileHandle | undefined;
  let created = false;
  try {
    file = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    created = true;
    const target = file;
    const hash = createHash("sha256");
    for (let offset = 0; offset < expected.bytes;) {
      const length = Math.min(HA_CHUNK_BYTES, expected.bytes - offset);
      await options.gate.chunk(length, async signal => {
        const bytes = await options.readChunk(offset, length, signal);
        signal.throwIfAborted();
        if (!(bytes instanceof Uint8Array) || bytes.byteLength !== length) throw new ClusterStateError("conflict", "verified-file-conflict");
        // Copy one bounded chunk so hashing and writing the same bytes cannot
        // be affected by reuse of a transport adapter's receive buffer.
        const buffer = Buffer.from(bytes);
        hash.update(buffer);
        await writeAll(target, buffer, offset, signal);
      });
      offset += length;
    }
    if (hash.digest("hex") !== expected.sha256) throw new ClusterStateError("conflict", "verified-file-conflict");
    // Even empty files go through the active resource gate. fsync before
    // atomic publication; link is no-replace, unlike rename over an old file.
    await options.gate.chunk(1, async signal => {
      signal.throwIfAborted();
      await target.sync();
      if ((await target.stat()).size !== expected.bytes) throw new ClusterStateError("conflict", "verified-file-conflict");
      signal.throwIfAborted();
      await confirmDirectory(options.directory, directory);
      signal.throwIfAborted();
      await link(temporary, final);
      await unlink(temporary);
      created = false;
      await directory.sync();
      await confirmDirectory(options.directory, directory);
    });
    options.signal.throwIfAborted();
    return expected;
  } finally {
    try {
      await file?.close();
      if (created) await unlink(temporary).catch(error => {
        if (!missing(error)) throw error;
      });
    } finally { await directory.close(); }
  }
}

/** Revalidate an already published staging object after an interrupted transfer.
 * No missing-object creation, unlink, overwrite or trusting a filename as a
 * digest. A stale/corrupt/linked object fails closed for explicit recovery. */
export async function verifyStagedFile(options: {
  directory: string;
  directoryIdentity?: DirectoryIdentity;
  expected: ReplicaFileDescriptor;
  gate: ChunkGate;
  signal: AbortSignal;
}): Promise<ReplicaFileDescriptor> {
  const expected = parseDescriptor(options.expected);
  options.signal.throwIfAborted();
  const directory = await privateDirectory(options.directory, options.directoryIdentity);
  const location = `/proc/self/fd/${directory.fd}/file-${expected.id}`;
  let file: FileHandle | undefined;
  try {
    file = await open(location, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const source = file;
    const before = await source.stat({ bigint: true });
    if (!before.isFile() || before.nlink !== 1n || (before.mode & 0o777n) !== 0o600n ||
        (process.getuid && before.uid !== BigInt(process.getuid())) || before.size !== BigInt(expected.bytes)) {
      throw new ClusterStateError("conflict", "verified-file-conflict");
    }
    const hash = createHash("sha256");
    const buffer = Buffer.alloc(Math.min(HA_CHUNK_BYTES, expected.bytes));
    for (let offset = 0; offset < expected.bytes;) {
      const length = Math.min(buffer.length, expected.bytes - offset);
      await options.gate.chunk(length, async signal => {
        let read = 0;
        while (read < length) {
          signal.throwIfAborted();
          const result = await source.read(buffer, read, length - read, offset + read);
          if (result.bytesRead === 0) throw new ClusterStateError("conflict", "verified-file-conflict");
          read += result.bytesRead;
        }
        hash.update(buffer.subarray(0, length));
      });
      offset += length;
    }
    if (hash.digest("hex") !== expected.sha256) throw new ClusterStateError("conflict", "verified-file-conflict");
    await options.gate.chunk(1, async signal => {
      const [after, atPath] = await Promise.all([source.stat({ bigint: true }), lstat(location, { bigint: true })]);
      const unchanged = (current: typeof before) => current.isFile() && current.nlink === 1n &&
        current.dev === before.dev && current.ino === before.ino && current.size === before.size &&
        current.mode === before.mode && current.uid === before.uid && current.gid === before.gid &&
        current.mtimeNs === before.mtimeNs && current.ctimeNs === before.ctimeNs;
      if (!unchanged(after) || !unchanged(atPath)) throw new ClusterStateError("conflict", "verified-file-conflict");
      signal.throwIfAborted();
      await confirmDirectory(options.directory, directory);
    });
    options.signal.throwIfAborted();
    return expected;
  } finally {
    try { await file?.close(); } finally { await directory.close(); }
  }
}
