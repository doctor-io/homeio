/* @vitest-environment jsdom */

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Taskbar, type TaskbarWindow } from "@/modules/shell/components/taskbar";

const entry = (id: string, extra: Partial<TaskbarWindow> = {}): TaskbarWindow => ({
  id,
  title: id,
  icon: "apps",
  running: true,
  active: false,
  minimized: false,
  ...extra,
});

function renderTaskbar(others: TaskbarWindow[], onWindowClick = vi.fn()) {
  render(
    <Taskbar
      pinned={["files", "terminal", "monitor", "store", "settings"].map((id) => entry(id, { running: false }))}
      others={others}
      panel={null}
      unreadCount={0}
      serverName="homeio"
      onTogglePanel={vi.fn()}
      onWindowClick={onWindowClick}
    />,
  );
  return onWindowClick;
}

describe("Taskbar", () => {
  it("folds the windows that don't fit into a menu that names them", () => {
    const onWindowClick = renderTaskbar(
      ["a", "b", "c", "d", "Gitea — git.homeio.local", "Syncthing"].map((id) => entry(id, { minimized: id === "Syncthing" })),
    );
    // Nine fit: five pinned and four others; the last two are behind "+2".
    fireEvent.click(screen.getByRole("button", { name: "2 more windows" }));
    const menu = screen.getByRole("menu", { name: "2 more windows" });
    expect(menu.textContent).toContain("Gitea — git.homeio.local");
    fireEvent.click(screen.getByRole("menuitem", { name: /Syncthing/ }));
    expect(onWindowClick).toHaveBeenCalledWith("Syncthing");
  });

  it("names a minimized window as such", () => {
    renderTaskbar([entry("Monitor", { minimized: true })]);
    expect(screen.getByRole("button", { name: "Monitor, minimized" })).toBeTruthy();
  });

  it("shows pinned apps after the separator and opens them on click", () => {
    const onAppClick = vi.fn();
    render(
      <Taskbar
        pinned={[entry("files")]}
        apps={[entry("jellyfin", { title: "Jellyfin", logoUrl: "/logo.svg" })]}
        others={[]}
        panel={null}
        unreadCount={0}
        serverName="homeio"
        onTogglePanel={vi.fn()}
        onWindowClick={vi.fn()}
        onAppClick={onAppClick}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Jellyfin" }));
    expect(onAppClick).toHaveBeenCalledWith("jellyfin");
  });
});
