import "server-only";

import { lstat } from "node:fs/promises";
import { historyFolder, type FileHistory, type FileVersionPreview } from "@/lib/shared/contracts/file-history";
import { resolvePathWithinFilesRoot } from "@/lib/server/modules/files/path-resolver";
import { historyEligible } from "@/lib/server/modules/files/file-history-capture";
import { decodeVersion, FileHistoryError, MAX_HISTORY_PATH_LENGTH } from "@/lib/server/modules/files/file-history-policy";
import { getVersion, listVersions } from "@/lib/server/modules/files/file-history-repository";
import { writeTextFile } from "@/lib/server/modules/files/service";

async function target(filePath: string) {
  if (filePath.length > MAX_HISTORY_PATH_LENGTH) throw new FileHistoryError("Invalid file path.", "invalid_path", 400);
  const resolved = await resolvePathWithinFilesRoot({ inputPath: filePath, allowHiddenSegments: false });
  const info = await lstat(resolved.absolutePath);
  if (!info.isFile()) throw new FileHistoryError("Choose a file.", "invalid_path", 400);
  return { resolved, info, eligible: await historyEligible(resolved, info) };
}

export async function readFileHistory(userId: string, filePath: string): Promise<FileHistory> {
  const { resolved, info, eligible } = await target(filePath);
  const { settings, versions } = await listVersions(userId, resolved.relativePath);
  const folder = historyFolder(resolved.relativePath);
  const tracking = eligible && settings.enabled && Boolean(folder && settings.folders.includes(folder));
  return { path: resolved.relativePath, eligible, tracking, current: { modifiedAt: info.mtime.toISOString(), mtimeMs: info.mtimeMs, sizeBytes: info.size }, versions: tracking ? versions : [] };
}

export async function previewFileVersion(userId: string, filePath: string, id: string): Promise<FileVersionPreview> {
  const { resolved, eligible } = await target(filePath);
  if (!eligible) throw new FileHistoryError("Version history is unavailable for this file.");
  const row = await getVersion(userId, resolved.relativePath, id);
  return { id, capturedAt: row.capturedAt.toISOString(), sizeBytes: row.sizeBytes, content: decodeVersion(row) };
}

export async function restoreFileVersion(userId: string, filePath: string, id: string, expectedMtimeMs: number) {
  const { resolved, info, eligible } = await target(filePath);
  if (!eligible || info.mtimeMs !== expectedMtimeMs) throw new FileHistoryError("File changed or cannot be safely preserved. Reload before restoring.", "write_conflict", 409);
  const row = await getVersion(userId, resolved.relativePath, id);
  return writeTextFile({ historyUserId: userId, requireHistory: true, path: resolved.relativePath, content: decodeVersion(row), expectedMtimeMs, includeHidden: false });
}
