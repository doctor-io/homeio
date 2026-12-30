import "server-only";

import { constants } from "node:fs";
import { open } from "node:fs/promises";
import path from "node:path";
import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { listSystemBackups, resolveManagedBackupRoot } from "@/lib/server/modules/system/backup-service";
import type { BackupArchiveCheck, SystemBackupSummary } from "@/lib/shared/contracts/system";

const BACKUP_ID = /^backup-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z$/;

/** Read only the managed archive, not a path supplied by a client or manifest.
 * The gzip trailer checks for accidental corruption; it is not a restore test.
 */
export async function checkBackupArchive(root: string, backup: Pick<SystemBackupSummary, "id" | "sizeBytes">) {
  if (!BACKUP_ID.test(backup.id)) throw new Error("Invalid backup identifier.");
  const filename = path.join(root, `${backup.id}.tar.gz`);
  const file = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await file.stat();
    if (!before.isFile() || before.size === 0 || before.size !== backup.sizeBytes) {
      throw new Error("The archive size does not match its backup record.");
    }
    await pipeline(
      file.createReadStream({ autoClose: false }),
      createGunzip(),
      new Writable({ write(_chunk, _encoding, done) { done(); } }),
      { signal: AbortSignal.timeout(30 * 60_000) },
    );
    const after = await file.stat();
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
      throw new Error("The archive changed during the check.");
    }
  } finally {
    await file.close();
  }
}

// Keep one in-flight check across the separately bundled GET and POST routes.
const state = globalThis as { __homeioBackupArchiveCheck?: BackupArchiveCheck };

export function getBackupArchiveCheck(): BackupArchiveCheck | null {
  return state.__homeioBackupArchiveCheck ?? null;
}

export async function startLatestBackupArchiveCheck() {
  const latest = (await listSystemBackups()).find((item) => item.status === "completed");
  if (!latest) return null;
  if (state.__homeioBackupArchiveCheck?.status === "running") return state.__homeioBackupArchiveCheck;
  const started: BackupArchiveCheck = { backupId: latest.id, status: "running", finishedAt: null };
  state.__homeioBackupArchiveCheck = started;
  void checkBackupArchive(resolveManagedBackupRoot(), latest).then(
    () => { state.__homeioBackupArchiveCheck = { ...started, status: "passed", finishedAt: new Date().toISOString() }; },
    () => { state.__homeioBackupArchiveCheck = { ...started, status: "failed", finishedAt: new Date().toISOString() }; },
  );
  return started;
}
