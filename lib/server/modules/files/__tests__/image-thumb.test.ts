import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { imageThumb } from "@/lib/server/modules/files/image-thumb";

it("shows an edited WebP as it is now, not as it was", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "image-thumb-"));
  const file = path.join(dir, "a.webp");
  const widthAfterSaving = async (width: number) => {
    await sharp({ create: { width, height: 10, channels: 3, background: "red" } }).webp().toFile(file);
    return (await sharp(await imageThumb(file)).metadata()).width;
  };
  expect(await widthAfterSaving(40)).toBe(40);
  expect(await widthAfterSaving(60)).toBe(60);
  await rm(dir, { recursive: true, force: true });
});
