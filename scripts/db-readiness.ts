import { setTimeout as delay } from "node:timers/promises";

const transient = new Set([
  "ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH", "ENETUNREACH", "ETIMEDOUT",
  "57P01", "57P02", "57P03", "08000", "08001", "08003", "08006",
]);

function retryable(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as NodeJS.ErrnoException).code;
  return code !== undefined
    ? transient.has(code)
    : error.message === "timeout exceeded when trying to connect";
}

/**
 * Wait for the real, authenticated TCP connection, not PostgreSQL's
 * temporary initialization socket. Never retry a migration or silently
 * retry an invalid password/database. Each probe has its own pool timeout.
 */
export async function waitForDatabase(
  probe: () => Promise<unknown>,
  options: { attempts?: number; pause?: (ms: number) => Promise<void> } = {},
): Promise<void> {
  const attempts = options.attempts ?? 30;
  const pause = options.pause ?? (ms => delay(ms));
  for (let attempt = 1; ; attempt++) {
    try {
      await probe();
      return;
    } catch (error) {
      if (attempt >= attempts || !retryable(error)) throw error;
      await pause(1000);
    }
  }
}
