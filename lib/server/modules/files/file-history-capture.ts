import "server-only";

import { randomUUID } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { lstat, open, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { HISTORY_MAX_FILE_BYTES, historyFolder } from "@/lib/shared/contracts/file-history";
import type { ResolvedFilesPath } from "@/lib/server/modules/files/path-resolver";
import { resolvePathWithinFilesRoot } from "@/lib/server/modules/files/path-resolver";
import { FileHistoryError, MAX_HISTORY_PATH_LENGTH } from "@/lib/server/modules/files/file-history-policy";
import { readHistoryPreferences, retainPreviousVersion } from "@/lib/server/modules/files/file-history-repository";

export function sameFile(a: Stats, b: Stats) {
  return a.isFile() && b.isFile() && a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
}

export async function historyEligible(resolved: ResolvedFilesPath, info: Stats) {
  return Boolean(historyFolder(resolved.relativePath)) && resolved.relativePath.length <= MAX_HISTORY_PATH_LENGTH && info.isFile() && info.nlink === 1 && (info.mode & 0o7000) === 0 && info.size <= HISTORY_MAX_FILE_BYTES && info.dev === (await stat(resolved.rootPath)).dev;
}

function stale(): never { throw new FileHistoryError("File changed since it was opened. Reload it before saving.", "write_conflict", 409); }

async function readPrior(resolved: ResolvedFilesPath, expected: Stats) {
  const fd = await open(resolved.absolutePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const before = await fd.stat();
    if (!sameFile(expected, before)) stale();
    const buffer = Buffer.alloc(before.size);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await fd.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) stale();
      offset += bytesRead;
    }
    if (!sameFile(before, await fd.stat())) stale();
    return buffer;
  } finally { await fd.close(); }
}

/** Store a tiny, compressed version before replacing a tracked file. The DB
 * transaction commits before the filesystem write, never the other way round. */
export async function captureBeforeTextWrite(input: {
  userId: string; resolved: ResolvedFilesPath; info: Stats; content: string; expectedMtimeMs?: number; required?: boolean;
}): Promise<"not_tracked" | "unchanged" | "captured"> {
  const { userId, resolved, info, content, required, expectedMtimeMs } = input;
  const folder = historyFolder(resolved.relativePath);
  if (!folder || !(await historyEligible(resolved, info)) || Buffer.byteLength(content) > HISTORY_MAX_FILE_BYTES) {
    if (required) throw new FileHistoryError("The current file cannot be safely preserved.");
    return "not_tracked";
  }
  const { settings } = await readHistoryPreferences(userId);
  if (!settings.enabled || !settings.folders.includes(folder)) {
    if (required) throw new FileHistoryError("Enable version history for this folder before restoring.");
    return "not_tracked";
  }
  if (expectedMtimeMs !== info.mtimeMs) stale();
  const previous = await readPrior(resolved, info);
  if (previous.equals(Buffer.from(content))) return "unchanged";
  const captured = await retainPreviousVersion(userId, resolved.relativePath, previous, () => replaceTrackedText(resolved, info, content));
  if (!captured && required) throw new FileHistoryError("Version history was disabled before restoration.");
  return captured ? "captured" : "not_tracked";
}

/** Same-directory temporary file, fsync and atomic rename. The original stays
 * intact on a failed/aborted write. Only used for eligible regular files. */
export async function replaceTrackedText(resolved: ResolvedFilesPath, expected: Stats, content: string) {
  const temporary = path.join(path.dirname(resolved.absolutePath), ".homeio-version-" + randomUUID());
  let created = false;
  try {
    const handle = await open(temporary, "wx", 0o600);
    created = true;
    try {
      await handle.writeFile(content, "utf8");
      const temporaryInfo = await handle.stat();
      if (temporaryInfo.uid !== expected.uid || temporaryInfo.gid !== expected.gid) await handle.chown(expected.uid, expected.gid);
      await handle.chmod(expected.mode & 0o777);
      await handle.sync();
    } finally { await handle.close(); }
    const target = await resolvePathWithinFilesRoot({ inputPath: resolved.relativePath, allowHiddenSegments: false });
    if (target.absolutePath !== resolved.absolutePath || !sameFile(expected, await lstat(resolved.absolutePath))) stale();
    await rename(temporary, resolved.absolutePath);
    created = false;
  } finally {
    if (created) await rm(temporary, { force: true }).catch(() => undefined);
  }
}
