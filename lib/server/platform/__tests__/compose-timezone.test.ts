import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { run } = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/platform/process", () => ({ run }));

import { compose } from "@/lib/server/platform/docker";

let envPath = "";
/** The TZ docker compose is started with; its own environment wins over the --env-file. */
async function zoneGiven(env: string | null) {
  if (env !== null) await writeFile(envPath, env);
  await compose({ composePath: "/x/docker-compose.yml", envPath, projectName: "x" }, ["up", "-d"]);
  const call = run.mock.calls.find(([binary]) => binary === "docker")!;
  expect(call[2].env.PATH).toBe(process.env.PATH);
  return call[2].env.TZ;
}

describe("the time zone an app gets", () => {
  beforeEach(async () => {
    vi.unstubAllEnvs();
    run.mockReset().mockImplementation(async (binary) => ({ stdout: binary === "timedatectl" ? "Europe/Paris\n" : "", stderr: "" }));
    envPath = path.join(await mkdtemp(path.join(os.tmpdir(), "zone-")), ".env");
  });

  it("is the server's, also without a .env or with one that only points back at TZ", async () => {
    expect(await zoneGiven(null)).toBe("Europe/Paris");
    for (const env of ["", "AppID=memos\nMY_TZ=Asia/Tokyo", "TZ=", "TZ=$TZ", "TZ=${TZ:-UTC}", 'TZ="\\$TZ"']) {
      run.mockClear();
      expect(await zoneGiven(env), env).toBe("Europe/Paris");
    }
  });

  it("stays the one chosen for the app, even when Homeio itself runs with another", async () => {
    vi.stubEnv("TZ", "America/New_York");
    expect(await zoneGiven("AppID=memos\nTZ=Asia/Tokyo")).toBeUndefined();
    run.mockClear();
    expect(await zoneGiven('TZ="Asia/Tokyo"')).toBeUndefined();
  });

  it("falls back on Homeio's own where there is no systemd, as in Docker", async () => {
    vi.stubEnv("TZ", "Asia/Tokyo");
    run.mockImplementation(async (binary) => {
      if (binary === "timedatectl") throw new Error("not found");
      return { stdout: "", stderr: "" };
    });
    expect(await zoneGiven("")).toBe("Asia/Tokyo");
  });
});
