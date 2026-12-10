import { describe, expect, it } from "vitest";
import {
  EMPTY_WINDOWS,
  isOpen,
  topWindow,
  windowManagerReducer as reduce,
  type WindowManagerState,
} from "@/modules/shell/window-manager/window-manager";

const start = EMPTY_WINDOWS as WindowManagerState<string>;
const open = (...ids: string[]) =>
  ids.reduce((state, id) => reduce(state, { type: "open", id }), start);

describe("windowManagerReducer", () => {
  it("stacks opened windows with the newest on top", () => {
    const state = open("files", "settings");
    expect(state.order).toEqual(["files", "settings"]);
    expect(topWindow(state)).toBe("settings");
  });

  it("raises a window that is opened again instead of duplicating it", () => {
    const state = reduce(open("files", "settings"), { type: "open", id: "files" });
    expect(state.order).toEqual(["settings", "files"]);
  });

  it("focus raises an open window and ignores a closed one", () => {
    const state = open("files", "settings", "monitor");
    expect(reduce(state, { type: "focus", id: "files" }).order).toEqual(["settings", "monitor", "files"]);
    expect(reduce(state, { type: "focus", id: "terminal" })).toBe(state);
  });

  it("hands focus to the next visible window when the top one is minimized", () => {
    const state = reduce(open("files", "settings"), { type: "minimize", id: "settings" });
    expect(topWindow(state)).toBe("files");
    expect(isOpen(state, "settings")).toBe(true);
  });

  it("keeps a closing window in the stack until the animation ends", () => {
    let state = reduce(open("files", "settings"), { type: "close", id: "settings" });
    expect(state.order).toContain("settings");
    expect(isOpen(state, "settings")).toBe(false);
    expect(topWindow(state)).toBe("files");
    state = reduce(state, { type: "closed", id: "settings" });
    expect(state.order).toEqual(["files"]);
  });

  it("reopening a closing window cancels the close", () => {
    const state = reduce(reduce(open("files"), { type: "close", id: "files" }), { type: "open", id: "files" });
    expect(state.closing).toEqual([]);
    expect(isOpen(state, "files")).toBe(true);
  });

  it("show desktop minimizes everything, then brings it all back", () => {
    let state = reduce(open("files", "settings"), { type: "toggle-show-desktop" });
    expect(topWindow(state)).toBeNull();
    state = reduce(state, { type: "toggle-show-desktop" });
    expect(state.minimized).toEqual([]);
    expect(topWindow(state)).toBe("settings");
  });

  it("a taskbar click opens, raises, then minimizes the top window", () => {
    let state = reduce(start, { type: "taskbar", id: "files" });
    expect(topWindow(state)).toBe("files");
    state = reduce(state, { type: "taskbar", id: "files" });
    expect(state.minimized).toEqual(["files"]);
    state = reduce(state, { type: "taskbar", id: "files" });
    expect(topWindow(state)).toBe("files");
    state = reduce(reduce(state, { type: "open", id: "settings" }), { type: "taskbar", id: "files" });
    expect(topWindow(state)).toBe("files");
  });
});
