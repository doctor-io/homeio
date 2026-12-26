import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const run = vi.hoisted(() => vi.fn());
vi.mock("@/lib/server/platform/process", () => ({ run }));

import { hasHeicTool, withImage } from "@/lib/server/platform/image";

let dir = "";
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "image-test-"));
  run.mockReset();
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const picture = (width: number, height: number, orientation?: number) => {
  const image = sharp({ create: { width, height, channels: 3, background: "red" } }).jpeg();
  return orientation ? image.withMetadata({ orientation }) : image;
};
const sizeOf = (file: string) =>
  withImage(file, async (image) => {
    const { info } = await image.toBuffer({ resolveWithObject: true });
    return [info.width, info.height];
  });

it("turns a JPEG as its camera says, without another program", async () => {
  await picture(40, 20, 6).toFile(path.join(dir, "a.jpg"));
  expect(await sizeOf(path.join(dir, "a.jpg"))).toEqual([20, 40]);
  expect(run).not.toHaveBeenCalled();
});

it("opens a HEIC through heif-convert, does not turn it twice when the tag is still there, and cleans up", async () => {
  let workDir = "";
  // Debian 12 writes the picture already turned, with orientation 6 left in.
  run.mockImplementation(async (_binary, args: string[]) => {
    workDir = path.dirname(args.at(-1)!);
    await picture(20, 40, 6).toFile(args.at(-1)!);
  });
  expect(await sizeOf(path.join(dir, "IMG_1.HEIC"))).toEqual([20, 40]);
  await expect(readdir(workDir)).rejects.toThrow("ENOENT");
});

it("takes the first picture of a HEIC that holds several, never its depth map", async () => {
  run.mockImplementation(async (_binary, args: string[]) => {
    const out = args.at(-1)!;
    await picture(30, 10).toFile(out.replace("photo.jpg", "photo-1.jpg"));
    await picture(8, 8).toFile(out.replace("photo.jpg", "photo-2.jpg"));
    await picture(4, 4).toFile(out.replace("photo.jpg", "photo-depth.jpg"));
  });
  expect(await sizeOf(path.join(dir, "burst.heic"))).toEqual([30, 10]);
});

it("asks again for the HEIC tool until it is there", async () => {
  run.mockRejectedValueOnce(new Error("not found"));
  expect(await hasHeicTool()).toBe(false);
  run.mockResolvedValue({ stdout: "/usr/bin/heif-convert" });
  expect(await hasHeicTool()).toBe(true);
  expect(await hasHeicTool()).toBe(true);
  expect(run).toHaveBeenCalledTimes(2);
});
