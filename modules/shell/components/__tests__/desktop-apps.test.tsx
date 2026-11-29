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
});
