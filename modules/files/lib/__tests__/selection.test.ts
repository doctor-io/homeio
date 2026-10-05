import { describe, expect, it } from "vitest";
import {
  EMPTY_SELECTION,
  clickItem,
  columnsInGrid,
  contextClickItem,
  marqueeSelect,
  moveFocus,
  pruneSelection,
  rectsIntersect,
  selectAll,
  selectedInOrder,
  type Selection,
} from "@/modules/files/lib/selection";

const order = ["/a", "/b", "/c", "/d", "/e"];
const keys = (selection: Selection) => [...selection.selected].sort();

describe("clickItem", () => {
  it("selects only the clicked item on a plain click", () => {
    const next = clickItem(clickItem(EMPTY_SELECTION, "/a", order), "/c", order);
    expect(keys(next)).toEqual(["/c"]);
    expect(next.anchor).toBe("/c");
  });

  it("toggles with Ctrl/Cmd and keeps the rest", () => {
    let next = clickItem(EMPTY_SELECTION, "/a", order);
    next = clickItem(next, "/c", order, { toggle: true });
    expect(keys(next)).toEqual(["/a", "/c"]);
    next = clickItem(next, "/a", order, { toggle: true });
    expect(keys(next)).toEqual(["/c"]);
  });

  it("selects a range from the anchor with Shift, in either direction", () => {
    const start = clickItem(EMPTY_SELECTION, "/b", order);
    expect(keys(clickItem(start, "/d", order, { range: true }))).toEqual(["/b", "/c", "/d"]);
    expect(keys(clickItem(start, "/a", order, { range: true }))).toEqual(["/a", "/b"]);
  });

  it("keeps the anchor across Shift clicks, like a desktop", () => {
    let next = clickItem(EMPTY_SELECTION, "/c", order);
    next = clickItem(next, "/e", order, { range: true });
    next = clickItem(next, "/a", order, { range: true });
    expect(keys(next)).toEqual(["/a", "/b", "/c"]);
  });

  it("adds a range to the selection with Ctrl/Cmd+Shift", () => {
    let next = clickItem(EMPTY_SELECTION, "/a", order);
    next = clickItem(next, "/c", order, { toggle: true });
    next = clickItem(next, "/e", order, { toggle: true, range: true });
    expect(keys(next)).toEqual(["/a", "/c", "/d", "/e"]);
  });
});

describe("contextClickItem", () => {
  it("keeps a multi-selection when right-clicking one of its items", () => {
    const selection = selectAll(order);
    expect(contextClickItem(selection, "/c").selected.size).toBe(5);
  });

  it("selects only an item outside the selection", () => {
    const selection = clickItem(EMPTY_SELECTION, "/a", order);
    expect(keys(contextClickItem(selection, "/d"))).toEqual(["/d"]);
  });
});

describe("moveFocus", () => {
  it("starts at the first item going down and the last going up", () => {
    expect(moveFocus(EMPTY_SELECTION, order, 1).focus).toBe("/a");
    expect(moveFocus(EMPTY_SELECTION, order, -1).focus).toBe("/e");
  });

  it("moves by a whole row in a grid and stops at the edges", () => {
    const at = clickItem(EMPTY_SELECTION, "/b", order);
    expect(moveFocus(at, order, 3).focus).toBe("/e");
    expect(moveFocus(at, order, -3).focus).toBe("/a");
  });

  it("extends from the anchor with Shift", () => {
    let next = clickItem(EMPTY_SELECTION, "/b", order);
    next = moveFocus(next, order, 1, { range: true });
    next = moveFocus(next, order, 1, { range: true });
    expect(keys(next)).toEqual(["/b", "/c", "/d"]);
    next = moveFocus(next, order, -3, { range: true });
    expect(keys(next)).toEqual(["/a", "/b"]);
  });
});

describe("marqueeSelect", () => {
  it("replaces the selection, or adds to it with a modifier", () => {
    const base = clickItem(EMPTY_SELECTION, "/a", order);
    expect(keys(marqueeSelect(base, ["/c", "/d"]))).toEqual(["/c", "/d"]);
    expect(keys(marqueeSelect(base, ["/c", "/d"], { additive: true }))).toEqual(["/a", "/c", "/d"]);
  });
});

describe("helpers", () => {
  it("drops items that left the folder", () => {
    const pruned = pruneSelection(selectAll(order), ["/a", "/c"]);
    expect(keys(pruned)).toEqual(["/a", "/c"]);
    expect(pruned.focus).toBeNull();
  });

  it("returns the same object when nothing changed", () => {
    const selection = selectAll(order);
    expect(pruneSelection(selection, order)).toBe(selection);
  });

  it("lists the selection in display order", () => {
    const selection = clickItem(clickItem(EMPTY_SELECTION, "/d", order), "/b", order, { toggle: true });
    expect(selectedInOrder(selection, order)).toEqual(["/b", "/d"]);
  });

  it("counts grid columns from item positions", () => {
    expect(columnsInGrid([10, 10, 10, 10, 160, 160])).toBe(4);
    expect(columnsInGrid([10, 60, 110])).toBe(1);
    expect(columnsInGrid([])).toBe(1);
  });

  it("detects overlapping rectangles", () => {
    expect(rectsIntersect({ left: 0, top: 0, right: 10, bottom: 10 }, { left: 5, top: 5, right: 20, bottom: 20 })).toBe(true);
    expect(rectsIntersect({ left: 0, top: 0, right: 10, bottom: 10 }, { left: 10, top: 0, right: 20, bottom: 10 })).toBe(false);
  });
});
