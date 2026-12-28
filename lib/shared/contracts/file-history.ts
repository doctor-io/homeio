/** A small, opt-in history of supported local text editor saves, not a backup. */
export const HISTORY_FOLDERS = ["Documents", "Download", "Media", "Pictures"] as const;
export const HISTORY_DAYS = [1, 7, 30] as const;
export const HISTORY_COUNTS = [1, 3, 5, 10] as const;
export const HISTORY_QUOTAS_MB = [1, 2, 4, 8] as const;
export const HISTORY_MAX_FILE_BYTES = 128 * 1024;
export type HistoryFolder = (typeof HISTORY_FOLDERS)[number];
export type FileHistorySettings = {
  enabled: boolean;
  folders: HistoryFolder[];
  retentionDays: (typeof HISTORY_DAYS)[number];
  maxVersions: (typeof HISTORY_COUNTS)[number];
  quotaMb: (typeof HISTORY_QUOTAS_MB)[number];
};
export const DEFAULT_FILE_HISTORY: FileHistorySettings = {
  enabled: false, folders: ["Documents"], retentionDays: 7, maxVersions: 3, quotaMb: 2,
};
export type FileHistoryPreferences = { settings: FileHistorySettings; usedBytes: number; entries: number };
export type FileVersion = { id: string; capturedAt: string; sizeBytes: number };
export type FileHistory = {
  path: string;
  eligible: boolean;
  tracking: boolean;
  current: { modifiedAt: string; mtimeMs: number; sizeBytes: number };
  versions: FileVersion[];
};
export type FileVersionPreview = FileVersion & { content: string };
export function historyFolder(filePath: string): HistoryFolder | null {
  const parts = filePath.split("/");
  const folder = parts[0] as HistoryFolder;
  if (parts.length < 2 || !HISTORY_FOLDERS.includes(folder) || parts.some((p) => !p || p.startsWith(".") || p.includes("\\") || p.includes("\0"))) return null;
  const name = parts.at(-1) ?? "";
  // Small UTF-8 documents, not binaries, logs, private dotfiles or executable scripts.
  return /\.(?:txt|md|csv|json|ya?ml)$/i.test(name) ? folder : null;
}
