import "server-only";

import { createHash } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import { z } from "zod";
import { DEFAULT_FILE_HISTORY, HISTORY_COUNTS, HISTORY_DAYS, HISTORY_FOLDERS, HISTORY_MAX_FILE_BYTES, HISTORY_QUOTAS_MB, historyFolder, type FileHistorySettings } from "@/lib/shared/contracts/file-history";

export class FileHistoryError extends Error {
  constructor(message: string, readonly code = "history_unavailable", readonly statusCode = 409) { super(message); }
}

export const SERVER_HISTORY_LIMIT = 16 * 1024 * 1024;
export const SERVER_HISTORY_MAX_ENTRIES = 512;
export const MAX_HISTORY_PATH_LENGTH = 1024;
const MIB = 1024 * 1024;
export const settingsSchema = z.object({
  enabled: z.boolean(), folders: z.array(z.enum(HISTORY_FOLDERS)).max(HISTORY_FOLDERS.length),
  retentionDays: z.number().refine((x) => (HISTORY_DAYS as readonly number[]).includes(x)),
  maxVersions: z.number().refine((x) => (HISTORY_COUNTS as readonly number[]).includes(x)),
  quotaMb: z.number().refine((x) => (HISTORY_QUOTAS_MB as readonly number[]).includes(x)),
}).strict().refine((s) => !s.enabled || s.folders.length > 0, "Select at least one folder");

export function parseHistorySettings(raw: unknown): FileHistorySettings {
  if (raw === undefined || raw === null) return { ...DEFAULT_FILE_HISTORY, folders: [...DEFAULT_FILE_HISTORY.folders] };
  const parsed = settingsSchema.safeParse(raw);
  if (!parsed.success) throw new FileHistoryError("Version history settings are invalid.");
  return { ...parsed.data, folders: [...new Set(parsed.data.folders)] } as FileHistorySettings;
}

export function encodeVersion(bytes: Buffer, filePath: string) {
  if (bytes.length > HISTORY_MAX_FILE_BYTES || !bytes.equals(Buffer.from(bytes.toString("utf8")))) throw new FileHistoryError("Only small UTF-8 text files are tracked.");
  const payload = gzipSync(bytes).toString("base64");
  return { payload, digest: createHash("sha256").update(bytes).digest("hex"), sizeBytes: bytes.length, storedBytes: Buffer.byteLength(payload) + Buffer.byteLength(filePath) + 512 };
}

export function decodeVersion(row: {payload: string; digest: string; sizeBytes: number}) {
  try {
    const data = gunzipSync(Buffer.from(row.payload, "base64"), { maxOutputLength: HISTORY_MAX_FILE_BYTES + 1 });
    if (data.length > HISTORY_MAX_FILE_BYTES || data.length !== row.sizeBytes || createHash("sha256").update(data).digest("hex") !== row.digest || !data.equals(Buffer.from(data.toString("utf8")))) throw Error("invalid history");
    return data.toString("utf8");
  } catch {
    throw new FileHistoryError("This version cannot be read.", "history_corrupt", 409);
  }
}

export type VersionRow = { id: string; path: string; capturedAt: Date; storedBytes: number; digest: string; sizeBytes: number };
/** Newest first. Remove expired, deselected, excessive per-file and over-budget rows. */
export function pruneHistory(rows: VersionRow[], settings: FileHistorySettings, now = Date.now()) {
  const keep: VersionRow[] = [];
  const remove: string[] = [];
  const counts = new Map<string, number>();
  let usedBytes = 0;
  const expires = now - settings.retentionDays * 86_400_000;
  for (const row of rows) {
    const count = counts.get(row.path) ?? 0;
    const folder = historyFolder(row.path);
    if (!settings.enabled || !folder || !settings.folders.includes(folder) || row.capturedAt.getTime() < expires || count >= settings.maxVersions || keep.length >= SERVER_HISTORY_MAX_ENTRIES || usedBytes + row.storedBytes > settings.quotaMb * MIB) {
      remove.push(row.id); continue;
    }
    keep.push(row); counts.set(row.path, count + 1); usedBytes += row.storedBytes;
  }
  return { keep, remove, usedBytes };
}
