// @vitest-environment jsdom
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SnapLayer } from "@/modules/shell/components/snap-layer";
import { snapStore } from "@/modules/shell/window-manager/snap";

afterEach(() => act(() => snapStore.reset()));

describe("SnapLayer", () => {
  it("shows the snap bar while a window is dragged, and where it would land", () => {
    render(<SnapLayer isVisible={() => true} />);
    expect(screen.queryByRole("group", { name: "Snap layouts" })).toBeNull();

    act(() => {
      snapStore.dragStart("files", "Files");
      snapStore.dragOver({ layout: "quarters", index: 1 });
    });

    const bar = screen.getByRole("group", { name: "Snap layouts" });
    expect(bar.querySelectorAll("[data-snap-zone]")).toHaveLength(2 + 3 + 2 + 4);
    expect(bar.querySelector('[data-snap-zone="quarters:1"]')?.className).toContain("bg-accent-fill");
    expect(screen.getByText("Release to snap Files here")).toBeTruthy();
  });

  it("puts a divider between two windows on the two halves", () => {
    render(<SnapLayer isVisible={() => true} />);
    act(() => {
      for (const [id, index] of [["files", 0], ["terminal", 1]] as const) {
        snapStore.dragStart(id, id);
        snapStore.dragOver({ layout: "halves", index });
        snapStore.dragEnd();
      }
    });

    expect(screen.getByRole("separator", { name: "Drag to resize both windows" })).toBeTruthy();
  });
});
