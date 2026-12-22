import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error plain .mjs script, no types
import { takePrebuilt } from "../prebuilt.mjs";

let root: string;
let app: string;
let archive: Buffer;
const git = (...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: app, encoding: "utf8" }).trim();
const buildId = () => readFile(path.join(app, ".next/BUILD_ID"), "utf8");

beforeEach(async () => {
  // In a commit hook git names the real repository in these: the test must not touch it.
  for (const name of Object.keys(process.env)) if (name.startsWith("GIT_")) vi.stubEnv(name, undefined);
  vi.spyOn(console, "log").mockImplementation(() => {});
  root = await mkdtemp(path.join(os.tmpdir(), "homeio-prebuilt-"));
  app = path.join(root, "app");
  for (const [dir, id] of [["app", "old"], ["published", "new"]]) {
    await mkdir(path.join(root, dir, ".next"), { recursive: true });
    await mkdir(path.join(root, dir, "dist-server"));
    await writeFile(path.join(root, dir, ".next/BUILD_ID"), id);
    await writeFile(path.join(root, dir, "dist-server/server.js"), id);
  }
  await writeFile(path.join(app, ".next/stale.js"), "");
  await writeFile(path.join(app, "package.json"), '{"version":"2.2.0"}');
  git("init", "-q");
  git("add", "package.json");
  git("commit", "-q", "--no-verify", "-m", "x");
  execFileSync("tar", ["-czf", path.join(root, "b.tgz"), "-C", path.join(root, "published"), ".next", "dist-server"]);
  archive = await readFile(path.join(root, "b.tgz"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

describe("the build published with a release", () => {
  it("replaces the old one, found by the exact commit", async () => {
    const fetchFile = vi.fn(async () => new Response(new Uint8Array(archive)));
    expect(await takePrebuilt(app, "v2.2.0", fetchFile)).toBe(true);
    expect(fetchFile).toHaveBeenCalledWith(
      `https://github.com/doctor-io/homeio/releases/download/v2.2.0/homeio-build-${git("rev-parse", "HEAD")}.tar.gz`,
    );
    expect(await buildId()).toBe("new");
    expect(await readFile(path.join(app, "dist-server/server.js"), "utf8")).toBe("new");
    await expect(stat(path.join(app, ".next/stale.js"))).rejects.toThrow();
    await expect(stat(path.join(app, ".prebuilt"))).rejects.toThrow();
  });

  it.each([
    ["missing", async () => new Response("", { status: 404 })],
    ["cut short", async () => new Response(new Uint8Array(archive.subarray(0, archive.length / 2)))],
    ["cut by a lost connection", async () => {
      let sent = false;
      return new Response(new ReadableStream({
        pull(controller) {
          if (sent) return controller.error(new Error("terminated"));
          sent = true;
          controller.enqueue(new Uint8Array(archive.subarray(0, archive.length / 2)));
        },
      }));
    }],
    ["unreachable", async () => { throw new Error("offline"); }],
  ])("is left alone when %s, so Homeio compiles", async (_, fetchFile) => {
    expect(await takePrebuilt(app, "v2.2.0", fetchFile)).toBe(false);
    expect(await buildId()).toBe("old");
    await expect(stat(path.join(app, ".prebuilt"))).rejects.toThrow();
  });

  it.each([undefined, "main", "v2.1.0"])("is not looked for on %s", async (ref) => {
    const fetchFile = vi.fn();
    expect(await takePrebuilt(app, ref, fetchFile)).toBe(false);
    expect(fetchFile).not.toHaveBeenCalled();
  });
});
