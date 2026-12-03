import { describe, expect, it } from "vitest";
import { pickedThenTurned } from "@/modules/apps/components/store/store-model";

describe("pickedThenTurned", () => {
  const apps = ["a", "b", "c", "d", "plex"];

  it("puts the picked apps first, in their order, and drops picks not in the list", () => {
    expect(pickedThenTurned(apps, ["plex", "x", "b"], 0)).toEqual(["plex", "b", "a", "c", "d"]);
  });

  it("turns the rest by the week", () => {
    expect(pickedThenTurned(apps, ["plex"], 1)).toEqual(["plex", "b", "c", "d", "a"]);
    expect(pickedThenTurned(apps, ["plex"], 4)).toEqual(["plex", "a", "b", "c", "d"]);
  });

  it("copes with nothing to turn", () => {
    expect(pickedThenTurned(["plex"], ["plex"], 3)).toEqual(["plex"]);
  });
});
