import { describe, expect, it } from "vitest";
import { canBeFavorite, placedPaths } from "@/modules/files/lib/favorite-drag";

describe("placedPaths", () => {
  const list = ["Media", "Pictures", "Documents"];

  it("adds a folder at the end, or before the row it was dropped on", () => {
    expect(placedPaths(list, ["Family"], null)).toEqual(["Media", "Pictures", "Documents", "Family"]);
    expect(placedPaths(list, ["Family"], "Pictures")).toEqual(["Media", "Family", "Pictures", "Documents"]);
  });

  it("moves a favorite already in the list instead of adding it twice", () => {
    expect(placedPaths(list, ["Documents"], "Media")).toEqual(["Documents", "Media", "Pictures"]);
    expect(placedPaths(list, ["Media"], null)).toEqual(["Pictures", "Documents", "Media"]);
  });

  it("puts a folder last when the row it was dropped before is gone", () => {
    expect(placedPaths(list, ["Family"], "Gone")).toEqual(["Media", "Pictures", "Documents", "Family"]);
  });
});

describe("canBeFavorite", () => {
  it("takes folders of Data only", () => {
    expect(canBeFavorite({ type: "folder", path: "Pictures/2026" })).toBe(true);
    expect(canBeFavorite({ type: "file", path: "Pictures/a.jpg" })).toBe(false);
    expect(canBeFavorite({ type: "folder", path: "Trash/Old" })).toBe(false);
    expect(canBeFavorite({ type: "folder", path: "Drive/abc/Work" })).toBe(false);
  });
});
