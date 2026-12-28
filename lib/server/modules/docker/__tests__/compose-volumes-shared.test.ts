import { describe, expect, it } from "vitest";

import { normalizeComposeStorageBindings } from "@/lib/server/modules/docker/compose-volumes";

type Options = { root?: string; hasData?: (directory: string) => boolean };

/** The folders the services end up with, in order. */
function folders(volumes: Record<string, string[]>, { root = "/DATA/AppData", hasData }: Options = {}) {
  const compose = ["services:", ...Object.entries(volumes).flatMap(([name, specs]) => [`  ${name}:`, "    image: x", "    volumes:", ...specs.map((spec) => `      - ${spec}`)])];
  const { composeContent } = normalizeComposeStorageBindings(compose.join("\n"), "/stacks", root, {
    appId: "demo",
    strategy: "app_target_path",
    otherAppDataRoots: ["/DATA/AppData"].filter((other) => other !== root),
    hasData,
  });
  return [...composeContent.matchAll(/^ {6}- ([^:]+):/gm)].map((match) => match[1]);
}

const adguard = {
  app: ["/DATA/AppData/$AppID/work:/opt/adguardhome/work", "/DATA/AppData/$AppID/conf:/opt/adguardhome/conf"],
  setup: ["/DATA/AppData/$AppID/conf:/conf"],
};

describe("folders an app's services share", () => {
  it("keeps one folder when two services see it under different paths", () => {
    expect(folders(adguard)).toEqual([
      "/DATA/AppData/demo/opt/adguardhome/work",
      "/DATA/AppData/demo/conf",
      "/DATA/AppData/demo/conf",
    ]);
    expect(folders({ web: ["static:/usr/share/nginx/html:ro"], app: ["static:/app/static"] })).toEqual([
      "/DATA/AppData/demo/static",
      "/DATA/AppData/demo/static",
    ]);
  });

  it("keeps two folders when two services mount them at the same path", () => {
    expect(folders({ db: ["db_data:/data"], cache: ["cache_data:/data"] })).toEqual([
      "/DATA/AppData/demo/db_data",
      "/DATA/AppData/demo/cache_data",
    ]);
  });

  it("does not put a kept folder where another volume already is", () => {
    // Keeping "conf" would land on the other service's /conf.
    const result = folders({ app: ["conf:/etc/app"], setup: ["conf:/setup"], other: ["other:/conf"] });
    expect(result).toEqual(["/DATA/AppData/demo/conf", "/DATA/AppData/demo/conf", "/DATA/AppData/demo/other"]);
  });

  it("follows the app to the data folder chosen on this server", () => {
    expect(folders(adguard, { root: "/mnt/disk/AppData" }).slice(1)).toEqual([
      "/mnt/disk/AppData/demo/conf",
      "/mnt/disk/AppData/demo/conf",
    ]);
  });

  it("leaves every other app where it has always been", () => {
    expect(folders({ app: ["/DATA/AppData/$AppID/library:/usr/src/app/upload"], db: ["pg:/var/lib/postgresql/data"] })).toEqual([
      "/DATA/AppData/demo/usr/src/app/upload",
      "/DATA/AppData/demo/var/lib/postgresql/data",
    ]);
  });

  it("goes back to the data of an earlier install rather than start empty", () => {
    const hasData = (directory: string) => directory === "/DATA/AppData/demo/data";
    expect(folders({ db: ["db_data:/data"], cache: ["cache_data:/data"] }, { hasData })).toEqual([
      "/DATA/AppData/demo/data",
      "/DATA/AppData/demo/data",
    ]);
  });
});
