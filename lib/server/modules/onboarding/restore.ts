import "server-only";

import path from "node:path";
import { hasAnyUsers } from "@/lib/server/modules/auth/repository";
import { listUsbDrives, mountUsbDrive } from "@/lib/server/modules/files/usb-storage";
import {
  getSystemBackupAvailability,
  listBackupsInDirectory,
  listSystemBackups,
  readSystemRestoreOutcome,
  scheduleRestoreOf,
} from "@/lib/server/modules/system/backup-service";
import type { SetupBackupSources, SetupRestoreRequest } from "@/lib/shared/contracts/onboarding";

// "Restore from a backup" in the first-run wizard. It runs before any account
// exists, so every entry point refuses once one does: from then on restoring
// is a Settings action behind a session, like everything else.

export class SetupClosedError extends Error {
  constructor() {
    super("Setup is finished on this server; restore from Settings instead.");
  }
}

async function assertSetupOpen() {
  if (await hasAnyUsers()) throw new SetupClosedError();
}

/** Where a USB disk keeps Homeio backups, the same place the server does under its data folder. */
const USB_BACKUP_FOLDER = path.join("Backups", "homeio");

export async function listSetupBackups(): Promise<SetupBackupSources> {
  await assertSetupOpen();
  return listBackupSources();
}

/** Backups on this server and on every USB disk, for the wizard and for Settings. */
export async function listBackupSources(): Promise<SetupBackupSources> {
  const [server, availability, drives] = await Promise.all([
    listSystemBackups(),
    getSystemBackupAvailability(),
    listUsbDrives().catch(() => []),
  ]);

  const usb = await Promise.all(
    drives.map(async (drive) => {
      // Mounted here so a disk nobody opened in Files still shows its backups.
      const mounted = drive.mountpoint ? drive : await mountUsbDrive(drive.id).catch(() => null);
      const backups = mounted?.mountpoint ? await listBackupsInDirectory(path.join(mounted.mountpoint, USB_BACKUP_FOLDER)) : [];
      return { driveId: drive.id, name: drive.label, backups };
    }),
  );

  return { availability: availability.restore, server, usb };
}

export async function startSetupRestore(request: SetupRestoreRequest) {
  await assertSetupOpen();
  return restoreFromSource(request);
}

/** Schedule the restore of one backup from this server or a USB disk. The server restarts. */
export async function restoreFromSource(request: SetupRestoreRequest) {
  const sources = await listBackupSources();
  const pool =
    request.source === "server"
      ? sources.server
      : (sources.usb.find((drive) => drive.driveId === request.driveId)?.backups ?? []);
  const backup = pool.find((entry) => entry.id === request.backupId);
  if (!backup) throw new Error("That backup is no longer there.");
  if (!sources.availability.available) throw new Error(sources.availability.reason ?? "Restoring isn't possible on this server.");
  return scheduleRestoreOf(backup);
}

/** How the restore is going. Only for whoever started it: the id is the key. */
export async function readSetupRestoreStatus(restoreId: string) {
  const outcome = await readSystemRestoreOutcome();
  return outcome && outcome.restoreId === restoreId ? outcome : null;
}
