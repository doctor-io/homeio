import { describe, expect, it } from "vitest";
import { pickedThenTurned, searchApps } from "@/modules/apps/components/store/store-model";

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

describe("searchApps", () => {
  it("puts an app of that name before one that only mentions it", () => {
    const app = (name: string, description = "") => ({ name, description, categories: [] as string[] }) as never;
    const found = searchApps([app("Eufy", "works with go2rtc"), app("My go2rtc"), app("go2rtc"), app("Plex")], "GO2RTC");
    expect(found.map((a: { name: string }) => a.name)).toEqual(["go2rtc", "My go2rtc", "Eufy"]);
  });
});
