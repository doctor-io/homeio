import "server-only";

import type { HostService, HostServiceLogs } from "@/lib/shared/contracts/system-services";

export const MAX_SERVICE_ROWS = 2_000;
export const SERVICE_LOG_LIMIT = 50;

// Literal service names only. Exclude globs, leading flags, escapes, paths,
// template definitions, or whitespace rather than treating them as commands.
export function isLiteralService(unit: unknown): unit is string {
  return typeof unit === "string" && unit.length <= 255 && /^(?!-)[A-Za-z0-9_.:-]+(?:@[A-Za-z0-9_.:-]+)?\.service$(?![\s\S])/.test(unit);
}

const state = (value: string | undefined) => value && /^[a-z][a-z0-9-]{0,31}$/.test(value) ? value : "unknown";
// Strip control characters and bidi overrides from untrusted host text.
const safeText = (value: string, max: number) => value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, " ").trim().slice(0, max);

export function parseServiceList(text: string, files: string) {
  const startup = new Map<string, string>();
  let partial = false;
  for (const line of files.split("\n").map((line) => line.trim()).filter(Boolean)) {
    const [unit, status] = line.split(/\s+/);
    // Unit-file templates and escaped unit names are not shown by this manager.
    if (isLiteralService(unit) && state(status) !== "unknown") startup.set(unit, status!);
  }
  const seen = new Set<string>();
  const rows: Omit<HostService, "management">[] = [];
  for (const line of text.split("\n").map((line) => line.trim()).filter(Boolean)) {
    const match = /^(\S+)\s+(\S+)\s+(\S+)\s+(\S+)(?:\s+(.*))?$/.exec(line);
    // Every server with a disk check has escaped names (systemd-fsck@dev-disk-by\x2d…): left out, nothing is missing.
    if (match?.[1]?.includes("\\x") && match[1].endsWith(".service")) continue;
    if (!match || !isLiteralService(match[1]) || seen.has(match[1])) {
      partial = true;
      continue;
    }
    if (rows.length >= MAX_SERVICE_ROWS) {
      partial = true;
      break;
    }
    const [, unit, load, active, sub, description = ""] = match;
    seen.add(unit!);
    rows.push({
      unit: unit!, description: safeText(description, 300), loadState: state(load),
      activeState: state(active), subState: state(sub), startup: startup.get(unit!) ?? null,
    });
  }
  return { rows, partial };
}

export function parseServiceProperties(text: string) {
  const props = new Map<string, string>();
  for (const line of text.split("\n")) {
    const at = line.indexOf("=");
    if (at <= 0) continue;
    const key = line.slice(0, at);
    // More than one output block is not an exact unit response.
    if (props.has(key)) return null;
    props.set(key, line.slice(at + 1).trim());
  }
  const unit = props.get("Id");
  if (!isLiteralService(unit)) return null;
  const pid = Number(props.get("MainPID"));
  const date = props.get("ActiveEnterTimestamp") ?? "";
  const matched = /^\w{3} (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) UTC$/.exec(date);
  const iso = matched ? `${matched[1]}T${matched[2]}Z` : "";
  const millis = Date.parse(iso);
  const activeState = state(props.get("ActiveState"));
  return {
    unit,
    names: (props.get("Names") ?? "").split(/\s+/).filter(Boolean),
    description: safeText(props.get("Description") ?? "", 300),
    loadState: state(props.get("LoadState")),
    activeState,
    subState: state(props.get("SubState")),
    startup: props.has("UnitFileState") ? state(props.get("UnitFileState")) : null,
    mainPid: Number.isSafeInteger(pid) && pid > 0 ? pid : null,
    activeSince: activeState === "active" && Number.isFinite(millis) && new Date(millis).toISOString().slice(0, 19) === iso.slice(0, 19) ? new Date(millis).toISOString() : null,
    canStart: props.get("CanStart") === "yes" && props.get("RefuseManualStart") === "no",
    canStop: props.get("CanStop") === "yes" && props.get("RefuseManualStop") === "no",
  };
}

export function parseServiceJournal(text: string): HostServiceLogs {
  let partial = false;
  const entries: HostServiceLogs["entries"] = [];
  for (const line of text.split("\n").filter((line) => line.trim())) {
    try {
      const entry: unknown = JSON.parse(line);
      if (!entry || typeof entry !== "object") { partial = true; continue; }
      const row = entry as { MESSAGE?: unknown; __REALTIME_TIMESTAMP?: unknown };
      if (typeof row.MESSAGE !== "string") { partial = true; continue; }
      const timestamp = typeof row.__REALTIME_TIMESTAMP === "string" && /^\d+$/.test(row.__REALTIME_TIMESTAMP) ? Number(row.__REALTIME_TIMESTAMP) : NaN;
      const millis = Number.isSafeInteger(timestamp) && timestamp > 0 ? Math.floor(timestamp / 1000) : NaN;
      if (!Number.isFinite(millis) || row.MESSAGE.length > 2000) partial = true;
      entries.push({ timestamp: Number.isFinite(millis) ? new Date(millis).toISOString() : null, message: safeText(row.MESSAGE, 2000) });
    } catch { partial = true; }
  }
  if (entries.length > SERVICE_LOG_LIMIT) partial = true;
  return { entries: entries.slice(-SERVICE_LOG_LIMIT), limit: SERVICE_LOG_LIMIT, status: partial ? "partial" : "available" };
}
