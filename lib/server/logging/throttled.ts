import "server-only";

import { logServerAction } from "./logger";

type ServerLogInput = Parameters<typeof logServerAction>[0];

/**
 * Warn once, then at most one summary per cooldown, for problems that
 * repeat on every poll (Docker unreachable, a host helper absent in a
 * container). The summary says how many repeats were held back, so the
 * log stays honest without a line every few seconds. State lives on
 * globalThis because production bundles duplicate module state.
 */
const store = globalThis as typeof globalThis & {
  __homeioThrottledLogs?: Map<string, { lastLoggedAt: number; suppressed: number }>;
};
const entries = store.__homeioThrottledLogs ??= new Map();

export const THROTTLED_LOG_COOLDOWN_MS = 5 * 60_000;

export function logThrottled(
  key: string,
  input: ServerLogInput,
  cooldownMs: number = THROTTLED_LOG_COOLDOWN_MS,
  now: number = Date.now(),
): boolean {
  const entry = entries.get(key);
  if (entry && now - entry.lastLoggedAt < cooldownMs) {
    entry.suppressed += 1;
    return false;
  }
  const suppressed = entry?.suppressed ?? 0;
  entries.set(key, { lastLoggedAt: now, suppressed: 0 });
  logServerAction({
    ...input,
    message: suppressed > 0
      ? `${input.message ?? input.action} (still happening; ${suppressed} repeats held back)`
      : input.message,
    meta: { ...input.meta, ...(suppressed > 0 ? { suppressed } : {}) },
  });
  return true;
}

/** Test seam only. */
export function _resetThrottledLogsForTesting(): void {
  entries.clear();
}
