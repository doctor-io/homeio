import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

type Row = { id: string; path: string; indexedAt: Date };
const state = vi.hoisted(() => ({ root: "", rows: [] as Row[], free: 100 * 1024 ** 3, codec: "hevc", make: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/db/drizzle", () => ({
  db: { select: () => ({ from: () => ({ where: () => ({ orderBy: async () => state.rows, limit: async () => state.rows.slice(0, 1) }) }) }) },
}));
vi.mock("@/lib/server/modules/files/path-resolver", () => ({ resolvePathWithinFilesRoot: async ({ inputPath }: { inputPath: string }) => ({ absolutePath: inputPath }) }));
vi.mock("@/lib/server/storage/data-root", () => ({ resolveLightVideosDir: () => path.join(state.root, "videos") }));
vi.mock("@/lib/server/logging/logger", () => ({ logServerAction: vi.fn() }));
vi.mock("@/lib/server/platform/media", () => ({
  hasVideoTools: async () => true,
  probeVideo: async () => ({ streams: [{ codec_name: state.codec }], format: { bit_rate: "1000000" } }),
  makeLightVideo: state.make,
}));
vi.mock("node:fs/promises", async (original) => ({ ...(await original<typeof import("node:fs/promises")>()), statfs: async () => ({ blocks: 1, bsize: 1, bavail: state.free }) }));

import { hasLightVideo, isLightAlready, lightVideo, prepareLightVideos } from "@/lib/server/modules/photos/light-videos";

const row = (id: string): Row => ({ id, path: `Pictures/${id}.mov`, indexedAt: new Date(Date.now() - 1000) });

beforeEach(async () => {
  state.root = await mkdtemp(path.join(os.tmpdir(), "light-videos-"));
  state.free = 100 * 1024 ** 3;
  state.codec = "hevc";
  state.make.mockReset().mockImplementation((_file: string, out: string) => writeFile(out, "small"));
});
afterEach(() => rm(state.root, { recursive: true, force: true }));

it("makes one copy per video, and again only once the video is indexed again", async () => {
  state.rows = [row("a"), row("b")];
  await prepareLightVideos();
  await prepareLightVideos();
  expect(state.make.mock.calls.map(([file]) => file)).toEqual(["Pictures/a.mov", "Pictures/b.mov"]);
  expect((await readdir(path.join(state.root, "videos"))).sort()).toEqual(["a.mp4", "b.mp4"]);
  expect(await lightVideo("a")).toMatchObject({ size: 5 });

  state.rows[0]!.indexedAt = new Date(Date.now() + 5);
  expect(await lightVideo("a")).toBeNull();
  await new Promise((resolve) => setTimeout(resolve, 10));
  await prepareLightVideos();
  expect(state.make).toHaveBeenCalledTimes(3);
});

it("does it again for a video edited while its copy was being made", async () => {
  state.rows = [row("edited")];
  state.make.mockImplementationOnce(async (_file: string, out: string) => {
    await new Promise((resolve) => setTimeout(resolve, 10));
    state.rows[0]!.indexedAt = new Date();
    await writeFile(out, "old");
  });
  await prepareLightVideos();
  expect(state.make).toHaveBeenCalledTimes(2);
  expect(await lightVideo("edited")).toMatchObject({ size: 5 });
});

it("goes on after a video that cannot be converted, without trying it again and again", async () => {
  state.rows = [row("broken"), row("fine")];
  state.make.mockRejectedValueOnce(new Error("no"));
  await prepareLightVideos();
  await prepareLightVideos();
  expect(state.make).toHaveBeenCalledTimes(2);
  expect(await readdir(path.join(state.root, "videos"))).toEqual(["fine.mp4"]);
});

it("plays the original when it is light already", async () => {
  state.rows = [row("light")];
  state.codec = "h264";
  await prepareLightVideos();
  expect(state.make).not.toHaveBeenCalled();
  expect((await stat(path.join(state.root, "videos", "light.mp4"))).size).toBe(0);
  expect(await hasLightVideo(state.rows[0]!)).toBe(false);

  const probe = (codec_name: string, bit_rate?: string) => ({ streams: [{ codec_name }], format: { bit_rate } });
  expect(isLightAlready(probe("h264", "17000000"), "a.mp4")).toBe(false);
  expect(isLightAlready(probe("h264"), "a.mp4")).toBe(false);
  expect(isLightAlready(probe("h264", "1000000"), "a.mkv")).toBe(false);
});

it("leaves the disk its last gigabytes", async () => {
  await mkdir(path.join(state.root, "videos"));
  state.rows = [row("late")];
  state.free = 1024 ** 3;
  await prepareLightVideos();
  expect(state.make).not.toHaveBeenCalled();
});

it("converts one video at a time, even asked from another copy of the module, as a route does", async () => {
  state.rows = [row("one"), row("two")];
  let active = 0;
  let most = 0;
  state.make.mockImplementation(async (_file: string, out: string) => {
    most = Math.max(most, ++active);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await writeFile(out, "small");
    active -= 1;
  });
  vi.resetModules();
  const other = await import("@/lib/server/modules/photos/light-videos");
  expect(other.prepareLightVideos).not.toBe(prepareLightVideos);
  await Promise.all([prepareLightVideos(), other.prepareLightVideos()]);
  expect(most).toBe(1);
  expect(state.make).toHaveBeenCalledTimes(2);
});
