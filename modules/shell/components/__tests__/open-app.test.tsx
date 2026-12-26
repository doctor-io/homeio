/* @vitest-environment jsdom */

import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppItem } from "@/modules/apps/components/app-grid-presenters";
import { createTestQueryClient, createWrapper } from "@/test/query-client-wrapper";

const mutate = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast }));
vi.mock("@/modules/apps/hooks/StoreActionsContext", () => ({ useSharedStoreActions: () => ({ operationsByApp: {} }) }));
vi.mock("@/modules/apps/hooks/useInstalledApps", () => ({ useInstalledApps: () => ({ data: [] }) }));
vi.mock("@/modules/apps/hooks/useUnmanagedContainers", () => ({
  useUnmanagedContainers: () => ({ data: [] }),
  useContainerAction: () => ({ mutate, isPending: false }),
}));
vi.mock("@/modules/apps/hooks/useStoreCatalog", () => ({ useStoreCatalog: () => ({ data: { apps: [] } }) }));

const { useAppMenu } = await import("@/modules/shell/components/app-menu");

const app = (extra: Partial<AppItem>) =>
  ({ id: "jellyfin", name: "Jellyfin", webUiPort: 8096, webUiUrl: null, containerName: "jellyfin", status: "running", condition: null, ...extra }) as AppItem;

describe("opening an app from its tile", () => {
  const open = vi.fn();
  const onOpenApp = vi.fn();
  const click = (item: AppItem) => {
    const { result } = renderHook(() => useAppMenu({ onOpenApp, onOpenTerminal: vi.fn() }), { wrapper: createWrapper(createTestQueryClient()) });
    return result.current.controller.openDashboardForApp(item);
  };
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("open", open);
  });

  it("goes to the app's address when it runs", async () => {
    await click(app({}));
    expect(open).toHaveBeenCalledWith(expect.stringMatching(/:8096$/), "_blank", "noopener,noreferrer");
    expect(onOpenApp).not.toHaveBeenCalled();
  });

  it("shows the app's window, where Start is, when it is stopped", async () => {
    await click(app({ status: "stopped" }));
    expect(open).not.toHaveBeenCalled();
    expect(onOpenApp).toHaveBeenCalledWith(expect.objectContaining({ appId: "jellyfin" }), "overview");
  });

  it("offers to start a stopped container Homeio did not deploy, which has no such window", async () => {
    await click(app({ id: "container:abc", name: "Portainer", containerName: "portainer", status: "unmanaged", condition: { condition: "stopped", exitCode: 0 } }));
    expect(open).not.toHaveBeenCalled();
    expect(onOpenApp).not.toHaveBeenCalled();
    const [message, options] = toast.mock.calls[0];
    expect(message).toBe("Portainer isn’t running");
    options.action.onClick();
    expect(mutate).toHaveBeenCalledWith({ containerName: "portainer", action: "start" }, expect.anything());
  });
});
