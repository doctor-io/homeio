import { describe, expect, it, beforeEach } from "vitest";
import { edgeZone, snapStore, splitPair, zoneRect } from "@/modules/shell/window-manager/snap";

// The canvas boards: a 1440×900 screen, so a 1440×816 work area above the taskbar.
const AREA = { width: 1440, height: 816 };

describe("snap zones", () => {
  it("splits the screen into the canvas halves", () => {
    expect(zoneRect({ layout: "halves", index: 0 }, AREA)).toEqual({ x: 12, y: 12, w: 702, h: 804 });
    expect(zoneRect({ layout: "halves", index: 1 }, AREA)).toEqual({ x: 726, y: 12, w: 702, h: 804 });
  });

  it("follows the divider and lays out thirds and quarters", () => {
    expect(zoneRect({ layout: "halves", index: 1 }, AREA, 0.75).w).toBeCloseTo(351);
    expect(zoneRect({ layout: "two-thirds", index: 1 }, AREA).x).toBeCloseTo(12 + 936 + 12);
    expect(zoneRect({ layout: "quarters", index: 3 }, AREA)).toEqual({ x: 726, y: 12 + 396 + 12, w: 702, h: 396 });
  });

  it("snaps to a half at the screen edges only", () => {
    expect(edgeZone(4, 1440)).toEqual({ layout: "halves", index: 0 });
    expect(edgeZone(1438, 1440)).toEqual({ layout: "halves", index: 1 });
    expect(edgeZone(700, 1440)).toBeNull();
  });
});

describe("snap store", () => {
  beforeEach(() => snapStore.reset());

  it("gives a zone to the window dropped on it and takes it from the one there", () => {
    snapStore.dragStart("files", "Files");
    snapStore.dragOver({ layout: "halves", index: 0 });
    snapStore.dragEnd();
    snapStore.dragStart("terminal", "Terminal");
    snapStore.dragOver({ layout: "halves", index: 0 });
    snapStore.dragEnd();

    expect(snapStore.get().snapped).toEqual({ terminal: { layout: "halves", index: 0 } });
  });

  it("pairs the two halves for the split divider", () => {
    for (const [id, index] of [["files", 0], ["terminal", 1]] as const) {
      snapStore.dragStart(id, id);
      snapStore.dragOver({ layout: "halves", index });
      snapStore.dragEnd();
    }
    snapStore.setRatio(0.9);

    expect(splitPair(snapStore.get().snapped, () => true)).toEqual({ left: "files", right: "terminal" });
    expect(snapStore.get().ratio).toBe(0.75);
    expect(splitPair(snapStore.get().snapped, (id) => id !== "terminal")).toBeNull();
  });
});
