import { describe, expect, it } from "vitest";

import { HOMEIO_ICONS } from "@/components/icons/icon-assets";
import {
  DESKTOP_WINDOWS,
  DESKTOP_WINDOWS_BY_ID,
  TASKBAR_PINNED,
} from "@/modules/shell/app-catalog";

describe("desktop app catalog", () => {
  it("declares every window id exactly once", () => {
    const ids = DESKTOP_WINDOWS.map((spec) => spec.id);

    expect(ids).toEqual([...new Set(ids)]);
  });

  it("pins each taskbar app once, and only apps that open a window", () => {
    expect(TASKBAR_PINNED).toEqual([...new Set(TASKBAR_PINNED)]);
    expect(TASKBAR_PINNED.filter((id) => !DESKTOP_WINDOWS_BY_ID.has(id))).toEqual([]);
  });

  it("indexes every window", () => {
    expect([...DESKTOP_WINDOWS_BY_ID.keys()]).toEqual(
      DESKTOP_WINDOWS.map((spec) => spec.id),
    );
  });

  it("gives every window a house icon that exists", () => {
    expect(DESKTOP_WINDOWS.filter((spec) => !(spec.icon in HOMEIO_ICONS)).map((s) => s.id)).toEqual([]);
  });

  it("gives every window a non-empty title and command subtitle", () => {
    const incomplete = DESKTOP_WINDOWS.filter(
      (spec) => !spec.title.trim() || !spec.commandSubtitle.trim(),
    ).map((spec) => spec.id);

    expect(incomplete).toEqual([]);
  });
});
