/* @vitest-environment jsdom */

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import type { AppItem } from "@/modules/apps/components/app-grid-presenters";

vi.mock("@/hooks/useDesktopPreferences", () => ({ useDesktopPreferences: () => ({ preferences: { pinnedApps: [] } }) }));

import { AppMenuContent } from "@/modules/shell/components/app-menu";

const container = (extra: Partial<AppItem> = {}): AppItem => ({
  id: "unmanaged:portainer",
  name: "Portainer",
  icon: () => null,
  logoUrl: null,
  color: "",
  bgColor: "",
  status: "unmanaged",
  category: "",
  webUiPort: 9443,
  webUiUrl: null,
  containerName: "portainer",
  updateAvailable: false,
  condition: { condition: "running" } as AppItem["condition"],
  ...extra,
});

function openMenu(app: AppItem) {
  render(
    <ContextMenu>
      <ContextMenuTrigger>target</ContextMenuTrigger>
      <AppMenuContent app={app} label="Running" tone="ok" busy={false} pinned={false} onAction={() => undefined} />
    </ContextMenu>,
  );
  fireEvent.contextMenu(screen.getByText("target"));
  return screen.getAllByRole("menuitem").map((item) => item.textContent?.replace(/Enter$/, "").trim());
}

describe("AppMenuContent for a container Homeio did not deploy", () => {
  it("offers to take it over or remove it", () => {
    expect(openMenu(container())).toEqual([
      "Open",
      "Name, icon and link…",
      "Live logs",
      "Open a terminal inside",
      "Restart",
      "Stop",
      "Manage with Homeio…",
      "Remove…",
    ]);
    expect(screen.getByText("Started outside Homeio. Let Homeio manage it to change its settings and uninstall it here.")).toBeTruthy();
  });

  it("offers neither for Homeio's own container", () => {
    expect(openMenu(container({ isHomeio: true }))).toEqual(["Open", "Name, icon and link…", "Live logs", "Open a terminal inside"]);
  });
});
