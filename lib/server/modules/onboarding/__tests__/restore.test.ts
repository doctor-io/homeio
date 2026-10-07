import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  hasAnyUsers: vi.fn(),
  scheduleRestoreOf: vi.fn(),
  readSystemRestoreOutcome: vi.fn(),
}));

vi.mock("@/lib/server/modules/auth/repository", () => ({ hasAnyUsers: mocks.hasAnyUsers }));
vi.mock("@/lib/server/modules/files/usb-storage", () => ({ listUsbDrives: vi.fn(async () => []), mountUsbDrive: vi.fn() }));
vi.mock("@/lib/server/modules/system/backup-service", () => ({
  getSystemBackupAvailability: vi.fn(async () => ({ restore: { available: true, reason: null } })),
  listBackupsInDirectory: vi.fn(async () => []),
  listSystemBackups: vi.fn(async () => [{ id: "backup-1", backupPath: "/DATA/Backups/homeio/backup-1.tar.gz" }]),
  readSystemRestoreOutcome: mocks.readSystemRestoreOutcome,
  scheduleRestoreOf: mocks.scheduleRestoreOf,
}));

import {
  SetupClosedError,
  listSetupBackups,
  readSetupRestoreStatus,
  startSetupRestore,
} from "@/lib/server/modules/onboarding/restore";

beforeEach(() => vi.clearAllMocks());

describe("restore from the first-run wizard", () => {
  it("refuses once an account exists", async () => {
    mocks.hasAnyUsers.mockResolvedValue(true);

    await expect(listSetupBackups()).rejects.toBeInstanceOf(SetupClosedError);
    await expect(startSetupRestore({ source: "server", backupId: "backup-1" })).rejects.toBeInstanceOf(SetupClosedError);
    expect(mocks.scheduleRestoreOf).not.toHaveBeenCalled();
  });

  it("restores only a backup it found itself", async () => {
    mocks.hasAnyUsers.mockResolvedValue(false);
    mocks.scheduleRestoreOf.mockResolvedValue({ restoreId: "r1" });

    await expect(startSetupRestore({ source: "server", backupId: "backup-9" })).rejects.toThrow("no longer there");
    await startSetupRestore({ source: "server", backupId: "backup-1" });
    expect(mocks.scheduleRestoreOf).toHaveBeenCalledWith(expect.objectContaining({ id: "backup-1" }));
  });

  it("tells how the restore went only to whoever holds its id", async () => {
    mocks.readSystemRestoreOutcome.mockResolvedValue({ restoreId: "r1", status: "running", step: "extracting" });

    expect(await readSetupRestoreStatus("r1")).toMatchObject({ status: "running" });
    expect(await readSetupRestoreStatus("someone-else")).toBeNull();
  });
});
