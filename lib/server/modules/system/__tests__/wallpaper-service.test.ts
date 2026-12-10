import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
// A fresh folder per run; the service keeps its wallpapers inside the stacks root.
vi.mock("@/lib/server/storage/data-root", async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const root = mkdtempSync(path.join(tmpdir(), "homeio-wallpapers-"));
  return { resolveStoreStacksRoot: () => root };
});

import { isCustomWallpaper, wallpaperThumbSrc } from "@/lib/desktop/appearance";
import {
  deleteCustomWallpaper,
  listCustomWallpapers,
  readCustomWallpaper,
  saveCustomWallpaper,
} from "@/lib/server/modules/system/wallpaper-service";

describe("wallpaper service", () => {
  it("re-encodes an upload, lists it, serves it and deletes it", async () => {
    const png = await sharp({ create: { width: 1600, height: 1000, channels: 3, background: "#1A66E0" } }).png().toBuffer();
    const src = await saveCustomWallpaper(png);

    expect(isCustomWallpaper(src)).toBe(true);
    expect(await listCustomWallpapers()).toEqual([src]);

    const name = src.split("/").pop() as string;
    const served = await readCustomWallpaper(name);
    expect((await sharp(served as Buffer).metadata()).format).toBe("webp");
    expect((await sharp((await readCustomWallpaper(name, true)) as Buffer).metadata()).width).toBe(384);
    expect(wallpaperThumbSrc(src)).toBe(`${src}?thumb=1`);
    expect(wallpaperThumbSrc("/images/7.jpg")).toBe("/images/thumbs/7.webp");

    expect(await deleteCustomWallpaper(name)).toBe(true);
    expect(await readCustomWallpaper(name, true)).toBeNull();
    expect(await listCustomWallpapers()).toEqual([]);
  });

  it("refuses a file that is not an image", async () => {
    await expect(saveCustomWallpaper(Buffer.from("not an image"))).rejects.toThrow();
  });

  it("never reads or deletes outside its own names", async () => {
    expect(await readCustomWallpaper("../../etc/passwd")).toBeNull();
    expect(await deleteCustomWallpaper("../stacks")).toBe(false);
  });
});
