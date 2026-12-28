import "server-only";

import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { PoolClient } from "pg";
import { pgPool } from "@/lib/server/db/postgres";
import { historyFolder, type FileHistorySettings, type FileHistoryPreferences } from "@/lib/shared/contracts/file-history";
import { FileHistoryError, encodeVersion, parseHistorySettings, pruneHistory, SERVER_HISTORY_LIMIT, SERVER_HISTORY_MAX_ENTRIES, type VersionRow } from "@/lib/server/modules/files/file-history-policy";

// One installation-wide advisory lock keeps quotas and row counts correct even
// across Next/server processes. For a capture it stays held until after the
// committed version and the atomic file replacement are both complete; disabling
// history cannot delete the captured version in between those two steps.
async function locked<T>(run: (client: PoolClient) => Promise<T>, afterCommit?: (result: T) => Promise<void>): Promise<T> {
  const client = await pgPool.connect();
  let acquired = false;
  let discard = false;
  let transactionOpen = false;
  try {
    const deadline = Date.now() + 5000;
    do {
      const result = await client.query<{ acquired: boolean }>("SELECT pg_try_advisory_lock(721443, 47001) AS acquired");
      acquired = result.rows[0]?.acquired === true;
      if (!acquired) await delay(50);
    } while (!acquired && Date.now() < deadline);
    if (!acquired) throw new FileHistoryError("Version history is busy. Try again shortly.", "history_busy", 503);
    await client.query("BEGIN");
    transactionOpen = true;
    const result = await run(client);
    await client.query("COMMIT");
    transactionOpen = false;
    await afterCommit?.(result);
    return result;
  } catch (error) {
    if (transactionOpen) await client.query("ROLLBACK").catch(() => { discard = true; });
    throw error;
  } finally {
    if (acquired) await client.query("SELECT pg_advisory_unlock(721443, 47001)").catch(() => { discard = true; });
    client.release(discard);
  }
}

async function settingsFor(client: PoolClient, userId: string) {
  const result = await client.query<{ settings: unknown }>("SELECT settings FROM file_history_preferences WHERE user_id = $1", [userId]);
  return parseHistorySettings(result.rows[0]?.settings);
}

async function prune(client: PoolClient, userId: string, settings: FileHistorySettings) {
  const result = await client.query<VersionRow>('SELECT id, path, captured_at AS "capturedAt", stored_bytes AS "storedBytes", size_bytes AS "sizeBytes", digest FROM file_versions WHERE user_id = $1 ORDER BY captured_at DESC, id DESC', [userId]);
  const trimmed = pruneHistory(result.rows, settings);
  if (trimmed.remove.length) await client.query("DELETE FROM file_versions WHERE user_id = $1 AND id = ANY($2::text[])", [userId, trimmed.remove]);
  return trimmed;
}

export function readHistoryPreferences(userId: string): Promise<FileHistoryPreferences> {
  return locked(async (client) => {
    const settings = await settingsFor(client, userId);
    const kept = await prune(client, userId, settings);
    return { settings, usedBytes: kept.usedBytes, entries: kept.keep.length };
  });
}

export function updateHistoryPreferences(userId: string, settings: FileHistorySettings, confirmed: boolean): Promise<FileHistoryPreferences> {
  return locked(async (client) => {
    const old = await settingsFor(client, userId);
    if (old.enabled && (!settings.enabled || old.folders.some((f) => !settings.folders.includes(f)) || settings.retentionDays < old.retentionDays || settings.maxVersions < old.maxVersions || settings.quotaMb < old.quotaMb) && !confirmed) {
      throw new FileHistoryError("Confirm removing versions outside the new settings.", "history_confirmation_required", 400);
    }
    await client.query("INSERT INTO file_history_preferences(user_id, settings) VALUES ($1, $2) ON CONFLICT(user_id) DO UPDATE SET settings = EXCLUDED.settings", [userId, JSON.stringify(settings)]);
    const kept = await prune(client, userId, settings);
    return { settings, usedBytes: kept.usedBytes, entries: kept.keep.length };
  });
}

export function listVersions(userId: string, path: string) {
  return locked(async (client) => {
    const settings = await settingsFor(client, userId);
    const { keep } = await prune(client, userId, settings);
    return { settings, versions: keep.filter((row) => row.path === path).map(({ id, capturedAt, sizeBytes }) => ({ id, capturedAt: capturedAt.toISOString(), sizeBytes })) };
  });
}

export function getVersion(userId: string, path: string, id: string) {
  return locked(async (client) => {
    const settings = await settingsFor(client, userId);
    const { keep } = await prune(client, userId, settings);
    if (!keep.some((row) => row.path === path && row.id === id)) throw new FileHistoryError("This version is no longer available.", "history_not_found", 404);
    const result = await client.query<{ payload: string; digest: string; sizeBytes: number; capturedAt: Date }>('SELECT payload, digest, size_bytes AS "sizeBytes", captured_at AS "capturedAt" FROM file_versions WHERE user_id = $1 AND path = $2 AND id = $3', [userId, path, id]);
    const row = result.rows[0];
    if (!row) throw new FileHistoryError("This version is no longer available.", "history_not_found", 404);
    return row;
  });
}

// Capture and commit before the original is replaced. If a later save fails,
// the prior content still exists. Adjacent identical captures are deduplicated.
export function retainPreviousVersion(userId: string, filePath: string, bytes: Buffer, replace?: () => Promise<void>) {
  return locked(async (client) => {
    const settings = await settingsFor(client, userId);
    const folder = historyFolder(filePath);
    if (!settings.enabled || !folder || !settings.folders.includes(folder)) return false;
    const encoded = encodeVersion(bytes, filePath);
    const current = await prune(client, userId, settings);
    if (current.keep.find((row) => row.path === filePath)?.digest === encoded.digest) return true;
    const id = randomUUID();
    const incoming: VersionRow = { id, path: filePath, capturedAt: new Date(), storedBytes: encoded.storedBytes, sizeBytes: encoded.sizeBytes, digest: encoded.digest };
    const fitted = pruneHistory([incoming, ...current.keep], settings);
    if (!fitted.keep.some((row) => row.id === id)) throw new FileHistoryError("There is not enough space in version history.");
    if (fitted.remove.length) await client.query("DELETE FROM file_versions WHERE user_id = $1 AND id = ANY($2::text[])", [userId, fitted.remove]);
    const total = await client.query<{ bytes: string; entries: string }>("SELECT COALESCE(SUM(stored_bytes), 0)::text AS bytes, COUNT(*)::text AS entries FROM file_versions");
    if (Number(total.rows[0]?.bytes) + encoded.storedBytes > SERVER_HISTORY_LIMIT || Number(total.rows[0]?.entries) + 1 > SERVER_HISTORY_MAX_ENTRIES) throw new FileHistoryError("Server version history is full. Reduce retention or disable history to free space.", "history_full", 409);
    await client.query("INSERT INTO file_versions(id, user_id, path, captured_at, size_bytes, stored_bytes, digest, payload) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [id, userId, filePath, incoming.capturedAt, encoded.sizeBytes, encoded.storedBytes, encoded.digest, encoded.payload]);
    return true;
  }, async (captured) => { if (captured && replace) await replace(); });
}
