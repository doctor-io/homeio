/* @vitest-environment jsdom */

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { AppItem } from "@/modules/apps/components/app-grid-presenters";
import type * as AppMenuModule from "@/modules/shell/components/app-menu";

const run = vi.fn();
const app = {
  id: "uptime-kuma",
  name: "Uptime Kuma",
  icon: () => null,
  logoUrl: null,
  status: "running",
  condition: null,
  busyAction: null,
  webUiUrl: null,
  webUiPort: 3001,
  updateAvailable: false,
  containerName: "uptime-kuma",
} as unknown as AppItem;

vi.mock("@/modules/shell/components/app-menu", async (importOriginal) => ({
  ...(await importOriginal<typeof AppMenuModule>()),
  useAppMenu: () => ({
    controller: { apps: [app], openDashboardForApp: vi.fn() },
    run,
    isBusy: () => false,
    pinnedApps: [],
    dialogs: null,
  }),
}));

const removeLink = vi.fn();
vi.mock("@/hooks/useDesktopLinks", () => ({
  useDesktopLinks: () => ({
    links: [{ id: "l1", name: "Proxmox", url: "https://192.168.1.39:8006", iconUrl: null }],
    save: { mutate: vi.fn(), isPending: false, error: null },
    remove: { mutate: removeLink },
  }),
}));

const { DesktopApps } = await import("@/modules/shell/components/desktop-apps");

function renderApps(editing: boolean) {
  render(<DesktopApps beside={false} editing={editing} order={[]} onReorder={vi.fn()} onOpenApp={vi.fn()} onOpenTerminal={vi.fn()} />);
}

describe("DesktopApps", () => {
  it("opens the app menu on right-click, like the launcher", () => {
    renderApps(false);
    fireEvent.contextMenu(screen.getByRole("button", { name: "Open Uptime Kuma" }));
    const menu = screen.getByRole("menu", { name: "Uptime Kuma" });
    fireEvent.click(screen.getByRole("menuitem", { name: /Settings/ }));
    expect(menu).toBeTruthy();
    expect(run).toHaveBeenCalledWith(app, "settings");
  });

  it("has no menu while the home screen is being arranged", () => {
    renderApps(true);
    fireEvent.contextMenu(screen.getByRole("button", { name: "Move Uptime Kuma" }));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("shows a link beside the apps, opens it on click and has its own short menu", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    renderApps(false);
    fireEvent.click(screen.getByRole("button", { name: "Open Proxmox" }));
    expect(open).toHaveBeenCalledWith("https://192.168.1.39:8006", "_blank", "noopener,noreferrer");
    fireEvent.contextMenu(screen.getByRole("button", { name: "Open Proxmox" }));
    screen.getByRole("menu", { name: "Proxmox" });
    expect(screen.queryByRole("menuitem", { name: /Stop|Restart|Logs/ })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: /Remove/ }));
    expect(removeLink).toHaveBeenCalledWith("l1", expect.anything());
  });
});
