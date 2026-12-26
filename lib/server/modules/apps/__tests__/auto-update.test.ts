import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/db/drizzle", () => ({ db: {} }));
vi.mock("@/lib/server/modules/store/service", () => ({
  checkAllAppsForUpdates: vi.fn(),
  startAppLifecycleAction: vi.fn(),
}));
vi.mock("@/lib/server/modules/apps/operations", () => ({ getStoreOperation: vi.fn() }));
vi.mock("@/lib/server/modules/notifications/service", () => ({ createNotification: vi.fn(async () => ({})) }));
vi.mock("@/lib/server/modules/system/backup-service", () => ({ getSystemBackupSettings: vi.fn() }));

import { autoUpdateHour, runAppAutoUpdate } from "@/lib/server/modules/apps/auto-update";
import { getStoreOperation } from "@/lib/server/modules/apps/operations";
import { createNotification } from "@/lib/server/modules/notifications/service";
import { checkAllAppsForUpdates, startAppLifecycleAction } from "@/lib/server/modules/store/service";

describe("app auto-update", () => {
  beforeEach(() => vi.clearAllMocks());

  it("runs the hour after the backup, or at 04:00 without one", () => {
    expect(autoUpdateHour({ enabled: true, time: "03:00" })).toBe(4);
    expect(autoUpdateHour({ enabled: true, time: "23:30" })).toBe(0);
    expect(autoUpdateHour({ enabled: false, time: "01:00" })).toBe(4);
  });

  it("updates the apps that have an update, one after the other, then says how it went", async () => {
    vi.mocked(checkAllAppsForUpdates).mockResolvedValue([
      { appId: "jellyfin", updateAvailable: true },
      { appId: "immich", updateAvailable: false },
      { appId: "nextcloud", updateAvailable: true },
    ] as never);
    const order: string[] = [];
    vi.mocked(startAppLifecycleAction).mockImplementation(async ({ appId }) => {
      order.push(appId);
      return { operationId: `op-${appId}` } as never;
    });
    vi.mocked(getStoreOperation).mockImplementation(async (id) => ({ status: id === "op-nextcloud" ? "error" : "success" }) as never);

    expect(await runAppAutoUpdate()).toEqual({ updated: ["jellyfin"], failed: ["nextcloud"] });
    expect(order).toEqual(["jellyfin", "nextcloud"]);
    expect(createNotification).toHaveBeenCalledWith(expect.objectContaining({ title: "Some app updates failed", kind: "error" }));
  });

  it("leaves a new major version to the person", async () => {
    vi.mocked(checkAllAppsForUpdates).mockResolvedValue([{ appId: "traefik", updateAvailable: true, majorUpdate: true }] as never);
    await runAppAutoUpdate();
    expect(startAppLifecycleAction).not.toHaveBeenCalled();
  });

  it("stays quiet when nothing needs updating", async () => {
    vi.mocked(checkAllAppsForUpdates).mockResolvedValue([{ appId: "immich", updateAvailable: false }] as never);
    await runAppAutoUpdate();
    expect(startAppLifecycleAction).not.toHaveBeenCalled();
    expect(createNotification).not.toHaveBeenCalled();
  });
});
