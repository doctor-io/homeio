import "server-only";
import type { BootHistorySession } from "@/lib/shared/contracts/system";

export const BOOT_HISTORY_LIMIT = 30;
type Record = { index: number; id: string; first: number; last: number };

export function normalizeBootId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const id = value.trim().replaceAll("-", "").toLowerCase();
  return /^[a-f0-9]{32}$/.test(id) ? id : null;
}

function microseconds(value: unknown): number | null {
  const number = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  return typeof number === "number" && Number.isSafeInteger(number) && number > 0 ? Math.floor(number / 1000) : null;
}

function textTimestamp(date: string, time: string): number | null {
  const value = Date.parse(`${date}T${time}Z`);
  return Number.isFinite(value) && new Date(value).toISOString().slice(0, 19) === `${date}T${time}` ? value : null;
}

function record(index: unknown, id: unknown, first: number | null, last: number | null): Record | null {
  const normalized = normalizeBootId(id);
  if (typeof index !== "number" || !Number.isSafeInteger(index) || !normalized || first === null || last === null) return null;
  return { index, id: normalized, first, last };
}

function jsonRecord(value: unknown): Record | null {
  if (!value || typeof value !== "object") return null;
  const row = value as { index?: unknown; boot_id?: unknown; first_entry?: unknown; last_entry?: unknown };
  return record(row.index, row.boot_id, microseconds(row.first_entry), microseconds(row.last_entry));
}

function textRecord(line: string): Record | null {
  // Older systemd releases ignore --output=json for --list-boots. LC_ALL=C and
  // --utc make the legacy column format unambiguous even on a localized host.
  const parts = /^\s*(-?\d+)\s+([a-fA-F0-9]{32})\s+\w{3}\s+(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2})\s+UTC\s*(?:[—–-]\s*)?\w{3}\s+(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2})\s+UTC\s*$/.exec(line);
  if (!parts) return null;
  return record(Number(parts[1]), parts[2], textTimestamp(parts[3]!, parts[4]!), textTimestamp(parts[5]!, parts[6]!));
}

export function parseBootHistory(output: string, currentId: string | null): { sessions: BootHistorySession[]; partial: boolean } {
  const trimmed = output.trim();
  let candidates: (Record | null)[];
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (!Array.isArray(parsed)) return { sessions: [], partial: true };
      candidates = parsed.map(jsonRecord);
    } catch {
      return { sessions: [], partial: true };
    }
  } else {
    candidates = trimmed.split("\n")
      .filter((line) => line.trim() && !/^\s*IDX\s+BOOT ID\s+FIRST ENTRY\s+LAST ENTRY\s*$/.test(line))
      .map(textRecord);
  }
  const seen = new Set<string>();
  let partial = false;
  const valid = candidates.filter((row): row is Record => {
    if (!row || seen.has(row.id)) {
      partial = true;
      return false;
    }
    seen.add(row.id);
    return true;
  }).sort((a, b) => b.index - a.index).slice(0, BOOT_HISTORY_LIMIT);
  const sessions = valid.map((row): BootHistorySession => {
    if (row.last < row.first) partial = true;
    return {
      status: currentId === null ? "unknown" : row.id === currentId ? "current" : "previous",
      firstRecordedAt: new Date(row.first).toISOString(),
      lastRecordedAt: new Date(row.last).toISOString(),
      observedSeconds: row.last >= row.first ? Math.floor((row.last - row.first) / 1000) : null,
    };
  });
  if (sessions.length && !sessions.some((session) => session.status === "current")) partial = true;
  return { sessions, partial };
}
