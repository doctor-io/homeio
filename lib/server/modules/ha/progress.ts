import "server-only";

import type { HaCopyProgress } from "@/lib/shared/contracts/ha";

/**
 * Live copy progress, fed only by real counters: dataset transfer stats
 * (bytes/files actually sent or received, including reused unchanged
 * files), capture dataset boundaries and receive verification steps.
 * Percent and ETA stay null until a real total is known — never faked.
 * In-memory only: a restart honestly reports idle, and the durable
 * journal (not this) decides what was committed.
 */

export type CopyStage = HaCopyProgress["stage"];

type Sample = { atMs: number; bytes: number };

const IDLE: HaCopyProgress = {
  active: false, stage: "idle", direction: null, percent: null,
  bytesTransferred: 0, bytesTotal: null, filesTransferred: null,
  filesTotal: null, speedBytesPerSecond: null, etaSeconds: null,
  currentLabel: null, startedAtMs: null, updatedAtMs: 0, message: null,
};

let current: HaCopyProgress = { ...IDLE };
let samples: Sample[] = [];

/** Plain label for a dataset id, safe for the screen (no paths). */
export function datasetLabel(datasetId: string | undefined): string | null {
  switch (datasetId) {
    case "homeio-db": return "Homeio database";
    case "files": return "files folder";
    case "app-stacks": return "app settings folder";
    case "app-data": return "app data folder";
    default: return datasetId ? "copied folder" : null;
  }
}

/** Percent/ETA/speed math, pure for tests. */
export function progressMath(input: {
  bytesTransferred: number;
  bytesTotal: number | null;
  samples: Sample[];
  nowMs: number;
}): { percent: number | null; speedBytesPerSecond: number | null; etaSeconds: number | null } {
  const { bytesTransferred, bytesTotal, samples: window, nowMs } = input;
  const percent = bytesTotal !== null && bytesTotal > 0
    ? Math.min(100, Math.max(0, Math.floor((bytesTransferred / bytesTotal) * 100)))
    : bytesTotal === 0 ? 100 : null;
  // Speed over the recent window (up to 10s), needing two samples apart.
  const recent = window.filter(s => nowMs - s.atMs <= 10_000);
  let speed: number | null = null;
  if (recent.length >= 2) {
    const first = recent[0];
    const last = recent[recent.length - 1];
    const seconds = (last.atMs - first.atMs) / 1000;
    if (seconds >= 0.5 && last.bytes >= first.bytes) {
      speed = Math.round((last.bytes - first.bytes) / seconds);
    }
  }
  const etaSeconds = speed !== null && speed > 0 && bytesTotal !== null &&
      bytesTotal > bytesTransferred
    ? Math.ceil((bytesTotal - bytesTransferred) / speed)
    : percent === 100 ? 0 : null;
  return { percent, speedBytesPerSecond: speed, etaSeconds };
}

function publish(patch: Partial<HaCopyProgress>, nowMs = Date.now()): HaCopyProgress {
  const next = { ...current, ...patch, updatedAtMs: nowMs };
  if (patch.bytesTransferred !== undefined &&
      patch.bytesTransferred !== current.bytesTransferred) {
    samples = [...samples.filter(s => nowMs - s.atMs <= 15_000),
      { atMs: nowMs, bytes: patch.bytesTransferred }];
  }
  const math = progressMath({
    bytesTransferred: next.bytesTransferred, bytesTotal: next.bytesTotal,
    samples, nowMs,
  });
  current = {
    ...next,
    percent: next.stage === "done" ? 100 : math.percent,
    speedBytesPerSecond: next.active ? math.speedBytesPerSecond : null,
    etaSeconds: next.active ? math.etaSeconds : next.stage === "done" ? 0 : null,
  };
  return current;
}

export function beginCopyProgress(direction: "sending" | "receiving"): HaCopyProgress {
  samples = [];
  current = { ...IDLE };
  return publish({
    active: true, stage: "preparing", direction, startedAtMs: Date.now(),
    currentLabel: direction === "sending"
      ? "checking the backup computer" : "waiting for the main computer",
  });
}

export function updateCopyProgress(patch: Partial<HaCopyProgress>): HaCopyProgress {
  if (!current.active && patch.active !== true) return current;
  return publish(patch);
}

export function finishCopyProgress(
  ok: boolean, message: string,
): HaCopyProgress {
  return publish({
    active: false, stage: ok ? "done" : "failed",
    message: message.slice(0, 2000),
    currentLabel: null,
    ...(ok && current.bytesTotal !== null
      ? { bytesTransferred: Math.max(current.bytesTransferred, current.bytesTotal) }
      : {}),
  });
}

export function getCopyProgress(): HaCopyProgress {
  return current;
}

/** Test hook: back to idle. */
export function resetCopyProgress(): void {
  samples = [];
  current = { ...IDLE };
}

/**
 * Which checkpoint a receive is actively running for, in this process.
 * A pending journal/reservation with no active receive here and no copy
 * running on the (authenticated) owner is stale and may be discarded;
 * a pending checkpoint owned by this running receive must block.
 */
const activeReceives = new Map<string, number>();

export function beginActiveReceive(checkpointId: string): void {
  activeReceives.set(checkpointId, Date.now());
}
export function endActiveReceive(checkpointId: string): void {
  activeReceives.delete(checkpointId);
}
export function activeReceiveCheckpointId(): string | null {
  return activeReceives.keys().next().value ?? null;
}
export function isReceiveActive(checkpointId: string): boolean {
  return activeReceives.has(checkpointId);
}
