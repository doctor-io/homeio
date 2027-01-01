import "server-only";

import { constants, type BigIntStats } from "node:fs";
import { lstat, open, opendir, readFile, type FileHandle } from "node:fs/promises";
import path from "node:path";
import { readMountInfo } from "@/lib/server/platform/storage";
import type { StorageAnalysisFolder, StorageAnalysisResult } from "@/lib/shared/contracts/storage-analysis";

const LOCAL_FILESYSTEMS = new Set([
  "ext2", "ext3", "ext4", "xfs", "btrfs", "zfs", "f2fs", "vfat", "exfat", "ntfs3", "ntfs",
  "tmpfs", "overlay", "jfs", "reiserfs", "bcachefs",
]);
const SHARED_VIEWS = new Set([".Shared", ".Network"]);
// Kept-aside trees from a switch into a mounted folder (publish-dataset.ts):
// reserved names at a copied folder's root, never copied back.
const HA_RESERVED_ROOT_ENTRY = /^\.ha-(?:new|pre)-[0-9a-f]{12}(?:-\d+)?$/;
const MAX_DEPTH = 32;
const MAX_FOLDERS = 100;
const DIRECTORY_FLAGS = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const fdPath = (handle: FileHandle) => `/proc/self/fd/${handle.fd}`;

export class StorageAnalysisError extends Error {
  constructor(message: string, public statusCode: number = 400, public code = "storage_analysis_unavailable") {
    super(message);
  }
}

export function validAnalysisPath(parts: string[]) {
  return parts.length <= MAX_DEPTH && parts.every((part) =>
    part.length > 0 && part !== "." && part !== ".." && !part.includes("/") &&
    !part.includes("\0") && !part.includes("\uFFFD") && Buffer.byteLength(part) <= 255
  ) && !SHARED_VIEWS.has(parts[0]);
}

type Mount = { id: string; point: string; fs: string };

function parseMounts(text: string): Mount[] {
  return text.split("\n").flatMap((line) => {
    const [before, after] = line.split(" - ");
    if (!before || !after) return [];
    const fields = before.split(" ");
    if (!fields[4]) return [];
    return [{
      id: fields[0],
      point: fields[4].replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(parseInt(octal, 8))),
      fs: after.split(" ")[0],
    }];
  });
}

async function mountId(handle: FileHandle) {
  const info = await readFile(`/proc/self/fdinfo/${handle.fd}`, "utf8");
  return /^mnt_id:\s*(\d+)/m.exec(info)?.[1];
}

function unavailable() {
  return new StorageAnalysisError("Only local managed storage can be analyzed. Check that the data folder is available.", 400);
}

function allocated(stat: BigIntStats) {
  return Number(stat.blocks) * 512;
}

type ScanOptions = {
  signal: AbortSignal;
  onProgress?: (entries: number) => void;
  maxEntries?: number;
  maxMs?: number;
  mountInfo?: string;
  accounting?: "replication";
  onFileBytes?: (bytes: number) => void;
};

/** Descriptor-relative, read-only traversal. Never open file contents or follow links.
 * Mount IDs catch same-device bind mounts in addition to the mount-table check.
 * Time and cancellation boundaries apply between filesystem calls, not to a blocked OS call.
 */
export async function scanStorage(rootPath: string, parts: string[], options: ScanOptions): Promise<StorageAnalysisResult> {
  if (process.platform !== "linux" || !path.isAbsolute(rootPath) || path.resolve(rootPath) === "/" || !validAnalysisPath(parts)) {
    throw unavailable();
  }
  const root = path.resolve(rootPath);
  const mounts = parseMounts(options.mountInfo ?? await readMountInfo());
  if (!mounts.length) throw unavailable();
  const mountById = new Map(mounts.map((mount) => [mount.id, mount]));
  const mountPoints = new Map(mounts.map((mount) => [mount.point, mount]));
  const deadline = performance.now() + (options.maxMs ?? 30_000);
  const seenHardLinks = new Set<string>();
  // Replication conservatively accounts logical sparse size and separate
  // hardlink copies; the original allocated-space UI behavior is unchanged.
  const sizeFor = (stat: BigIntStats) => options.accounting === "replication"
    ? Number(stat.size > stat.blocks * 512n ? stat.size : stat.blocks * 512n)
    : allocated(stat);
  const result: StorageAnalysisResult = {
    path: [...parts], totalBytes: 0, folders: [], otherFolderBytes: 0, otherFolderCount: 0,
    filesBytes: 0, filesCount: 0, entriesScanned: 0,
    skipped: { links: 0, mounts: 0, unreadable: 0, special: 0, depthLimited: 0, hardLinks: 0 },
    limit: null, completedAt: "",
  };

  const check = () => {
    options.signal.throwIfAborted();
    if (result.limit) return false;
    if (performance.now() >= deadline) result.limit = "time";
    else if (result.entriesScanned >= (options.maxEntries ?? 200_000)) result.limit = "entries";
    return !result.limit;
  };

  const openLocal = async (name: string, parent?: FileHandle, allowedMount?: string) => {
    const handle = await open(parent ? path.join(fdPath(parent), name) : name, DIRECTORY_FLAGS);
    try {
      const id = await mountId(handle);
      const mount = id ? mountById.get(id) : undefined;
      if (!mount || !LOCAL_FILESYSTEMS.has(mount.fs) || (allowedMount && id !== allowedMount)) throw unavailable();
      return { handle, id: mount.id };
    } catch (error) {
      await handle.close();
      throw error;
    }
  };

  // Open every component without following symlinks, including the configured root.
  let current: FileHandle | undefined;
  let rootMount = "";
  try {
    const initial = await openLocal("/");
    current = initial.handle;
    rootMount = initial.id;
    let logical = "/";
    for (const segment of root.split("/").filter(Boolean)) {
      if (!check()) throw unavailable();
      logical = path.join(/* turbopackIgnore: true */ logical, segment);
      const mount = mountPoints.get(logical);
      if (mount && !LOCAL_FILESYSTEMS.has(mount.fs)) throw unavailable();
      const next = await openLocal(segment, current);
      await current.close();
      current = next.handle;
      rootMount = next.id;
    }
    for (const segment of parts) {
      if (!check()) throw unavailable();
      logical = path.join(/* turbopackIgnore: true */ logical, segment);
      if (mountPoints.has(logical)) throw unavailable();
      const next = await openLocal(segment, current, rootMount);
      await current.close();
      current = next.handle;
    }
  } catch (error) {
    await current?.close();
    options.signal.throwIfAborted();
    if (error instanceof StorageAnalysisError) throw error;
    throw unavailable();
  }

  const addFolder = (folder: StorageAnalysisFolder) => {
    result.folders.push(folder);
    result.folders.sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name));
    if (result.folders.length > MAX_FOLDERS) {
      result.otherFolderBytes += result.folders.pop()!.bytes;
      result.otherFolderCount++;
    }
  };

  // All child opens are anchored to the already verified parent descriptor.
  async function walk(handle: FileHandle, logical: string, depth: number, collect: boolean): Promise<number> {
    let bytes = 0;
    let dir;
    try {
      dir = await opendir(fdPath(handle));
    } catch {
      if (collect) throw unavailable();
      result.skipped.unreadable++;
      return bytes;
    }
    try {
      while (check()) {
        let entry;
        try {
          entry = await dir.read();
        } catch {
          result.skipped.unreadable++;
          break;
        }
        if (!entry) break;
        if (!check()) break;
        result.entriesScanned++;
        options.onProgress?.(result.entriesScanned);
        const entryPath = path.join(logical, entry.name);
        if (logical === root && options.accounting === "replication" &&
            HA_RESERVED_ROOT_ENTRY.test(entry.name)) {
          continue;
        }
        if (logical === root && SHARED_VIEWS.has(entry.name)) {
          // .Shared/.Network are views onto other data, recreated by
          // Homeio on each node. Storage analysis reports them as
          // skipped mounts; replication excludes them by design (they
          // are not data to copy), so they must not block admission.
          if (options.accounting !== "replication") result.skipped.mounts++;
          continue;
        }
        if (mountPoints.has(entryPath)) {
          result.skipped.mounts++;
          continue;
        }
        if (entry.name.includes("\uFFFD")) {
          result.skipped.unreadable++;
          continue;
        }
        let stat;
        try {
          stat = await lstat(path.join(fdPath(handle), entry.name), { bigint: true });
        } catch {
          result.skipped.unreadable++;
          continue;
        }
        if (stat.isSymbolicLink()) {
          result.skipped.links++;
          continue;
        }
        if (stat.isDirectory()) {
          if (depth >= MAX_DEPTH) {
            result.skipped.depthLimited++;
            continue;
          }
          if (!check()) break;
          let child: FileHandle | undefined;
          let folderBytes = 0;
          try {
            child = (await openLocal(entry.name, handle, rootMount)).handle;
            const opened = await child.stat({ bigint: true });
            if (opened.ino !== stat.ino || opened.dev !== stat.dev) {
              result.skipped.unreadable++;
              continue;
            }
            folderBytes = sizeFor(opened) + await walk(child, entryPath, depth + 1, false);
          } catch (error) {
            options.signal.throwIfAborted();
            if (error instanceof StorageAnalysisError) result.skipped.mounts++;
            else result.skipped.unreadable++;
            continue;
          } finally {
            await child?.close();
          }
          bytes += folderBytes;
          if (collect) addFolder({ name: entry.name, bytes: folderBytes });
        } else if (stat.isFile()) {
          if (stat.nlink > 1n && options.accounting !== "replication") {
            const key = `${stat.dev}:${stat.ino}`;
            if (seenHardLinks.has(key)) {
              result.skipped.hardLinks++;
              continue;
            }
            seenHardLinks.add(key);
          }
          const size = sizeFor(stat);
          if (options.accounting === "replication") options.onFileBytes?.(size);
          bytes += size;
          if (collect) {
            result.filesBytes += size;
            result.filesCount++;
          }
        } else {
          result.skipped.special++;
        }
      }
    } finally {
      await dir.close();
    }
    return bytes;
  }

  try {
    result.totalBytes = await walk(current, path.join(root, ...parts), parts.length, true);
    if (options.accounting === "replication") result.totalBytes += sizeFor(await current.stat({ bigint: true }));
    options.signal.throwIfAborted();
    result.completedAt = new Date().toISOString();
    return result;
  } finally {
    await current.close();
  }
}
