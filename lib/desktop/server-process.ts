import type { SystemMetricsSnapshot } from "@/lib/shared/contracts/system";

// Clocks and uptime are both the server's, but sampling adds a little jitter.
const RESTART_TOLERANCE_MS = 10_000;

export type ProcessIdentity = { pid: number; startedAtMs: number };

export function identifyProcess(snapshot: SystemMetricsSnapshot | undefined): ProcessIdentity | null {
  if (!snapshot?.process) return null;
  const sampledAtMs = Date.parse(snapshot.timestamp);
  if (!Number.isFinite(sampledAtMs)) return null;
  return {
    pid: snapshot.process.pid,
    startedAtMs: sampledAtMs - snapshot.process.uptimeSeconds * 1_000,
  };
}

export function isSameProcess(before: ProcessIdentity | null, after: ProcessIdentity | null) {
  if (!before || !after) return false;
  return (
    before.pid === after.pid &&
    Math.abs(before.startedAtMs - after.startedAtMs) < RESTART_TOLERANCE_MS
  );
}
