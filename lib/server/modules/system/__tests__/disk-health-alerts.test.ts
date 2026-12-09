import { beforeEach, describe, expect, it, vi } from "vitest";

const { snapshotMock, notifyMock } = vi.hoisted(() => ({
  snapshotMock: vi.fn(),
  notifyMock: vi.fn(),
}));

vi.mock("@/lib/server/modules/system/service", () => ({ getSystemMetricsSnapshot: snapshotMock }));
vi.mock("@/lib/server/modules/notifications/service", () => ({ createNotification: notifyMock }));

import { checkDiskHealth } from "@/lib/server/modules/system/disk-health-alerts";

const failingDisk = {
  device: "/dev/sdb",
  name: "Seagate",
  vendor: null,
  type: "HD",
  sizeBytes: null,
  status: "degraded",
  smartStatus: "Failing",
  temperatureCelsius: 40,
  powerOnHours: null,
};

describe("checkDiskHealth", () => {
  beforeEach(() => {
    globalThis.__homeioDiskHealthAlertState = undefined;
    notifyMock.mockResolvedValue(undefined);
  });

  it("sends one notification per new problem and remembers it", async () => {
    snapshotMock.mockResolvedValue({ storage: { smart: { disks: [failingDisk] } } });

    await checkDiskHealth(0);
    expect(notifyMock).toHaveBeenCalledTimes(1);
    expect(notifyMock).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Disk health warning", kind: "error" }),
    );

    await checkDiskHealth(60_000);
    expect(notifyMock).toHaveBeenCalledTimes(1);
  });

  it("does nothing when SMART is not available", async () => {
    snapshotMock.mockResolvedValue({ storage: { smart: null } });
    await expect(checkDiskHealth(0)).resolves.toEqual([]);
    expect(notifyMock).not.toHaveBeenCalled();
  });

  it("tries again on the next check when a notification could not be saved", async () => {
    snapshotMock.mockResolvedValue({ storage: { smart: { disks: [failingDisk] } } });
    notifyMock.mockRejectedValueOnce(new Error("db down"));

    await expect(checkDiskHealth(0)).resolves.toEqual([]);
    const retried = await checkDiskHealth(60_000);
    expect(retried.map((alert) => alert.issue)).toEqual(["smart-failing"]);
    expect(notifyMock).toHaveBeenCalledTimes(2);
  });

  it("keeps a recovery to announce when its notification fails", async () => {
    snapshotMock.mockResolvedValue({ storage: { smart: { disks: [failingDisk] } } });
    await checkDiskHealth(0);

    snapshotMock.mockResolvedValue({
      storage: { smart: { disks: [{ ...failingDisk, status: "healthy", smartStatus: "Ok" }] } },
    });
    notifyMock.mockRejectedValueOnce(new Error("db down"));
    await expect(checkDiskHealth(60_000)).resolves.toEqual([]);

    const retried = await checkDiskHealth(120_000);
    expect(retried.map((alert) => alert.issue)).toEqual(["recovered"]);
  });
});

