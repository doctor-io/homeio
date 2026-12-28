import "server-only";
import { readFile } from "node:fs/promises";
import { uptime } from "node:os";
import { serverEnv } from "@/lib/server/env";
import { isContainerRuntime } from "@/lib/server/modules/system/update-service";
import { run } from "@/lib/server/platform/process";
import { BOOT_HISTORY_LIMIT, normalizeBootId, parseBootHistory } from "@/lib/server/modules/system/boot-history-parser";
import type { BootHistorySnapshot } from "@/lib/shared/contracts/system";

async function readBootHistory(): Promise<BootHistorySnapshot> {
  const now = Date.now();
  const result: BootHistorySnapshot = {
    status: "unavailable", reason: null, uptimeSeconds: null, estimatedBootAt: null,
    sessions: [], limit: BOOT_HISTORY_LIMIT, checkedAt: new Date(now).toISOString(),
  };
  if (serverEnv.DEMO_MODE) return { ...result, reason: "demo" };
  if (process.platform !== "linux") return { ...result, reason: "unsupported" };
  if (isContainerRuntime()) return { ...result, reason: "container" };

  const seconds = uptime();
  if (Number.isFinite(seconds) && seconds >= 0) {
    result.uptimeSeconds = Math.floor(seconds);
    result.estimatedBootAt = new Date(now - seconds * 1000).toISOString();
  }
  const currentId = await readFile("/proc/sys/kernel/random/boot_id", "utf8")
    .then(normalizeBootId).catch(() => null);
  const args = ["--list-boots", "--system", "--no-pager", "--no-legend", "--utc", "--output=json", `--lines=${BOOT_HISTORY_LIMIT}`];
  try {
    const { stdout, stderr } = await run("journalctl", args, {
      timeoutMs: 8_000, maxBuffer: 512 * 1024, loggableArgs: args,
      env: { ...process.env, LC_ALL: "C", TZ: "UTC", SYSTEMD_COLORS: "0" },
    });
    const { sessions, partial } = parseBootHistory(stdout, currentId);
    if (!sessions.length) {
      return { ...result, reason: partial || stderr.trim() ? "journal_unavailable" : "no_records" };
    }
    const incomplete = partial || Boolean(stderr.trim());
    return { ...result, sessions, status: incomplete ? "partial" : "available", reason: incomplete ? "partial_records" : null };
  } catch {
    // Do not expose raw journal output, permission details, or host identifiers.
    return { ...result, reason: "journal_unavailable" };
  }
}

// Concurrent authenticated requests share one bounded, read-only journal query.
let pending: Promise<BootHistorySnapshot> | null = null;
export function getBootHistory(): Promise<BootHistorySnapshot> {
  pending ??= readBootHistory().finally(() => { pending = null; });
  return pending;
}
