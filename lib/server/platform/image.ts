import "server-only";

import { mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp, { type Sharp } from "sharp";
import { run } from "@/lib/server/platform/process";
import { isHeic } from "@/lib/shared/media-types";

// Its cache goes by file name: an edited WebP came out as its old version.
sharp.cache(false);

const OPTIONS = { failOn: "none", limitInputPixels: 200_000_000 } as const;

let heicTool = false;
/** Whether this host can decode HEIC. A "no" is asked again: an update installs the tool after Homeio has started. */
export async function hasHeicTool() {
  heicTool ||= await run("which", ["heif-convert"], { quiet: true, allowedExitCodes: [1] })
    .then(({ stdout }) => stdout.trim().length > 0, () => false);
  return heicTool;
}

/**
 * Opens a picture the right way up. sharp reads a HEIC's size and date but not
 * its pixels (HEVC is left out of its build), so heif-convert makes a JPEG first.
 */
export async function withImage<T>(file: string, work: (image: Sharp) => Promise<T>): Promise<T> {
  if (!isHeic(file)) return work(sharp(file, OPTIONS).rotate());
  const dir = await mkdtemp(path.join(os.tmpdir(), "homeio-heic-"));
  try {
    await run("heif-convert", ["-q", "90", file, path.join(dir, "photo.jpg")], { loggableArgs: ["-q", "90"] });
    // A file with several pictures gives photo-1.jpg, photo-2.jpg…; a portrait also gives photo-depth.jpg.
    const single = path.join(dir, "photo.jpg");
    const picture = await stat(single).then(() => single, () => path.join(dir, "photo-1.jpg"));
    // Already turned, though Debian 12 leaves the EXIF orientation in: no rotate().
    return await work(sharp(picture, OPTIONS));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
