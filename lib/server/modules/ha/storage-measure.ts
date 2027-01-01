import "server-only";

import { constants } from "node:fs";
import { open, opendir, readFile, statfs, mkdir, rmdir, unlink, type FileHandle } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { readMountInfo } from "@/lib/server/platform/storage";
import { scanStorage } from "@/lib/server/modules/system/storage-analysis-scan";
import { ClusterStateError } from "./state";

const DIR_FLAGS = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const fdPath = (handle: FileHandle) => `/proc/self/fd/${handle.fd}`;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const supported = new Set(["ext2", "ext3", "ext4", "xfs", "btrfs", "zfs", "f2fs"]);
// Explicit test/dev override only (integration tests on tmpfs/overlay).
// Never set this in production: ephemeral filesystems lose HA state.
const ephemeralAllowed = () => process.env.HOMEIO_HA_ALLOW_EPHEMERAL_FS === "true";
function isLocalPersistent(fs: string, writable: boolean): boolean {
  return writable && (supported.has(fs) ||
    (ephemeralAllowed() && (fs === "tmpfs" || fs === "overlay")));
}
function filesystemIdOf(dev: bigint): string {
  // Linux dev_t decode; must match the Python inventory helper's identity.
  const major = Number(((dev >> 8n) & 0xfffn) | ((dev >> 32n) & ~0xfffn));
  const minor = Number((dev & 0xffn) | ((dev >> 12n) & ~0xffn));
  return `dev-${major}:${minor}`;
}

function count(value: bigint): number {
  if (value < 0n || value > MAX_SAFE) throw new ClusterStateError("invalid");
  return Number(value);
}
function safePath(input: string): string {
  if (process.platform !== "linux" || !path.isAbsolute(input) || input.includes("\0") ||
      input !== path.resolve(input) || input === "/") throw new ClusterStateError("unsafe-path");
  return input;
}

/** Reuse the existing descriptor-relative scanner, selecting conservative
 * logical/allocated accounting (including separate hardlinks). No hashing,
 * file content reads, parallel workers, or background scan is started here.
 * Any truncated/unreadable/unmanaged/special/unsupported-link inventory is
 * incomplete and must block admission rather than undercounting. */
export async function measureManagedDataset(root: string, options: {
  signal: AbortSignal; maxEntries?: number; maxMs?: number;
  onProgress?: (entries: number) => void;
}) {
  safePath(root);
  let largestFile = 0;
  const maxEntries = options.maxEntries ?? 1_000_000;
  const maxMs = options.maxMs ?? 15 * 60_000;
  if (!Number.isSafeInteger(maxEntries) || maxEntries <= 0 || maxEntries > 10_000_000 ||
      !Number.isSafeInteger(maxMs) || maxMs <= 0 || maxMs > 60 * 60_000) throw new ClusterStateError("invalid");
  const result = await scanStorage(root, [], {
    ...options, maxEntries, maxMs, accounting: "replication",
    onFileBytes: size => { largestFile = Math.max(largestFile, size); },
  });
  if (result.limit || Object.values(result.skipped).some(amount => amount !== 0) ||
      !Number.isSafeInteger(result.totalBytes) || !Number.isSafeInteger(largestFile)) {
    throw new ClusterStateError("conflict", "storage-measure-conflict");
  }
  return { bytes: result.totalBytes, stagingBytes: largestFile, entries: result.entriesScanned + 1 };
}

type MountInfo = { id: string; device: string; root: string; point: string; fs: string; writable: boolean };
function decodeMountPath(value: string) {
  return value.replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(parseInt(octal, 8)));
}
function findMount(raw: string, id: string): MountInfo {
  for (const line of raw.split("\n")) {
    const [left, right] = line.split(" - ");
    if (!left || !right) continue;
    const fields = left.split(" ");
    if (fields[0] !== id || fields.length < 6 || !/^\d+:\d+$/.test(fields[2])) continue;
    return { id, device: fields[2], root: decodeMountPath(fields[3]), point: decodeMountPath(fields[4]),
      fs: right.split(" ")[0], writable: fields[5].split(",").includes("rw") };
  }
  throw new ClusterStateError("conflict", "storage-measure-conflict");
}

/** Open each path segment through a held descriptor and no-follow, so a
 * concurrent symlink replacement cannot divert the probe outside its root. */
export async function openManagedDirectory(input: string): Promise<FileHandle> {
  safePath(input);
  let current = await open("/", DIR_FLAGS);
  try {
    for (const segment of input.split("/").filter(Boolean)) {
      const next = await open(path.join(fdPath(current), segment), DIR_FLAGS);
      await current.close();
      current = next;
    }
    return current;
  } catch {
    await current.close();
    throw new ClusterStateError("unsafe-path");
  }
}

async function emptyDirectory(handle: FileHandle): Promise<boolean> {
  const dir = await opendir(fdPath(handle));
  try { return await dir.read() === null; }
  finally { await dir.close(); }
}

/** A tiny, explicit, isolated capability probe ONLY in a confirmed empty,
 * admin-selected target. Never touches existing files or recursively deletes.
 * For native root service, verify arbitrary UID/GID and permission retention. */
async function probeCapabilities(handle: FileHandle): Promise<{ unixOwnership: boolean; caseSensitive: boolean }> {
  const name = `.homeio-ha-probe-${randomUUID()}`;
  const location = path.join(fdPath(handle), name);
  await mkdir(location, { mode: 0o700 });
  const probe = await open(location, DIR_FLAGS).catch(async () => {
    await rmdir(location);
    throw new ClusterStateError("unsafe-path");
  });
  let first = false, second = false;
  try {
    const upperPath = path.join(fdPath(probe), "Case");
    const file = await open(upperPath, "wx", 0o600);
    first = true;
    let unixOwnership = false;
    try {
      await file.writeFile("HA capability probe", "utf8");
      if (process.getuid?.() === 0) {
        await file.chown(65534, 65534);
        await file.chmod(0o640);
        const stat = await file.stat();
        unixOwnership = stat.uid === 65534 && stat.gid === 65534 && (stat.mode & 0o777) === 0o640;
      } else {
        // Non-root service user: ownership of its own files + mode
        // preservation is what replication needs; foreign uid/gid entries
        // fail closed later under the "require" ownership policy.
        await file.chmod(0o640);
        const stat = await file.stat();
        unixOwnership = stat.uid === process.getuid?.() && (stat.mode & 0o777) === 0o640;
      }
      await file.sync();
    } finally { await file.close(); }
    const lower = await open(path.join(fdPath(probe), "case"), "wx", 0o600);
    second = true;
    await lower.close();
    return { unixOwnership, caseSensitive: true };
  } finally {
    try {
      if (second) await unlink(path.join(fdPath(probe), "case"));
      if (first) await unlink(path.join(fdPath(probe), "Case"));
    } finally {
      await probe.close();
      await rmdir(location);
    }
  }
}

/** Report per-filesystem identity (mount device shared by bind aliases),
 * current usable bytes/inodes and canonical path within that filesystem.
 * Initial supported target types are ext4/XFS; pooled/dynamic/network/FAT
 * storage must not be miscounted or assumed to preserve Linux semantics.
 * Explicit writeProbe only on an empty directory, otherwise capabilities
 * remain false until a trusted local probe verifies them. */
export async function measureTargetDirectory(input: string, options: { writeProbe: boolean }) {
  const canonical = safePath(input);
  const handle = await openManagedDirectory(canonical);
  try {
    const info = await readFile(`/proc/self/fdinfo/${handle.fd}`, "utf8");
    const id = /^mnt_id:\s*(\d+)/m.exec(info)?.[1];
    if (!id) throw new ClusterStateError("conflict", "storage-measure-conflict");
    const mount = findMount(await readMountInfo(), id);
    const relative = path.relative(mount.point, canonical);
    if (relative.startsWith("..") || path.isAbsolute(relative)) throw new ClusterStateError("unsafe-path");
    const filesystemPath = path.posix.join(mount.root, relative).replace(/^\/+/, "");
    // Never give the admission workflow an entire filesystem root.
    if (!filesystemPath || filesystemPath === ".") throw new ClusterStateError("unsafe-path");
    const existing = await emptyDirectory(handle) ? "empty" as const : "unknown" as const;
    const localPersistent = isLocalPersistent(mount.fs, mount.writable);
    let capabilities = { unixOwnership: false, caseSensitive: false };
    if (localPersistent && existing === "empty" && options.writeProbe) {
      try { capabilities = await probeCapabilities(handle); }
      catch { throw new ClusterStateError("conflict", "storage-measure-conflict"); }
    }
    // After the probe, re-check that the directory still refers to the path
    // and is empty before returning approval inputs.
    const actual = await handle.stat({ bigint: true });
    const rechecked = await openManagedDirectory(canonical);
    try {
      const atPath = await rechecked.stat({ bigint: true });
      const recheckInfo = await readFile(`/proc/self/fdinfo/${rechecked.fd}`, "utf8");
      if (actual.dev !== atPath.dev || actual.ino !== atPath.ino ||
          /^mnt_id:\s*(\d+)/m.exec(recheckInfo)?.[1] !== id ||
          (existing === "empty" && !await emptyDirectory(handle))) throw new ClusterStateError("conflict", "storage-measure-conflict");
    } finally { await rechecked.close(); }
    const fs = await statfs(fdPath(handle), { bigint: true });
    return {
      filesystemId: filesystemIdOf(actual.dev),
      mountId: mount.id, filesystemPath, existing,
      totalBytes: count(fs.bsize * fs.blocks), availableBytes: count(fs.bsize * fs.bavail),
      availableInodes: fs.files === 0n ? null : count(fs.ffree),
      localPersistent, ...capabilities,
    };
  } finally { await handle.close(); }
}


/** Read-only descriptor-anchored mount identity for locally approved source,
 * target and protected roots. No probe, data enumeration or mutation.
 * Different bind aliases share the same filesystemId/filesystemPath. */
export async function inspectManagedRoot(input: string) {
  const canonical = safePath(input);
  const handle = await openManagedDirectory(canonical);
  try {
    const info = await readFile(`/proc/self/fdinfo/${handle.fd}`, "utf8");
    const id = /^mnt_id:\s*(\d+)/m.exec(info)?.[1];
    if (!id) throw new ClusterStateError("conflict", "storage-measure-conflict");
    const mount = findMount(await readMountInfo(), id);
    const relative = path.relative(mount.point, canonical);
    if (relative === ".." || relative.startsWith("../") || path.isAbsolute(relative)) {
      throw new ClusterStateError("unsafe-path");
    }
    const actual = await handle.stat({ bigint: true });
    const rechecked = await openManagedDirectory(canonical);
    try {
      const atPath = await rechecked.stat({ bigint: true });
      const recheckInfo = await readFile(`/proc/self/fdinfo/${rechecked.fd}`, "utf8");
      if (actual.dev !== atPath.dev || actual.ino !== atPath.ino ||
          /^mnt_id:\s*(\d+)/m.exec(recheckInfo)?.[1] !== id) throw new ClusterStateError("conflict", "storage-measure-conflict");
    } finally { await rechecked.close(); }
    return {
      path: canonical, filesystemId: filesystemIdOf(actual.dev), mountId: mount.id,
      filesystemPath: path.posix.join(mount.root, relative),
      inode: actual.ino.toString(), localPersistent: isLocalPersistent(mount.fs, mount.writable),
    };
  } finally { await handle.close(); }
}
