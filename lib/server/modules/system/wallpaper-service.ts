import "server-only";

import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { CUSTOM_WALLPAPER_PATH_PREFIX } from "@/lib/desktop/appearance";
import { resolveStoreStacksRoot } from "@/lib/server/storage/data-root";

export const WALLPAPER_MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const WALLPAPER_MAX_WIDTH = 2560;
const WALLPAPER_WEBP_QUALITY = 80;
const WALLPAPER_NAME = /^[0-9a-f-]{36}\.webp$/;
const THUMB_DIRECTORY = ".thumbs";

/** The 384px version pickers show, so a grid of photos stays light. */
const makeThumb = (image: Buffer) => sharp(image).resize({ width: 384 }).webp({ quality: 72 }).toBuffer();

function wallpaperDirectory() {
  // Inside the stacks root, not beside it: in Docker that root is the /stacks
  // volume and its parent is "/", which no volume keeps. Backups take it too.
  return path.join(resolveStoreStacksRoot(), ".wallpapers");
}

// Decodes with sharp (so a non-image fails here), caps the size and re-encodes
// as WebP: a 5 MB photo ends up around 100-300 KB.
export async function saveCustomWallpaper(input: Buffer) {
  const output = await sharp(input, { limitInputPixels: 100_000_000 })
    .rotate()
    .resize({ width: WALLPAPER_MAX_WIDTH, withoutEnlargement: true })
    .webp({ quality: WALLPAPER_WEBP_QUALITY })
    .toBuffer();
  const name = `${randomUUID()}.webp`;
  const directory = wallpaperDirectory();
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, name), output);
  await mkdir(path.join(directory, THUMB_DIRECTORY), { recursive: true });
  await writeFile(path.join(directory, THUMB_DIRECTORY, name), await makeThumb(output));
  return `${CUSTOM_WALLPAPER_PATH_PREFIX}${name}`;
}

/** Every uploaded wallpaper, newest first, as the paths the desktop stores. */
export async function listCustomWallpapers() {
  const directory = wallpaperDirectory();
  const names = await readdir(directory).catch(() => [] as string[]);
  const entries = await Promise.all(
    names
      .filter((name) => WALLPAPER_NAME.test(name))
      .map(async (name) => ({ name, mtime: (await stat(path.join(directory, name))).mtimeMs })),
  );
  return entries.sort((a, b) => b.mtime - a.mtime).map((entry) => `${CUSTOM_WALLPAPER_PATH_PREFIX}${entry.name}`);
}

export async function deleteCustomWallpaper(name: string) {
  if (!WALLPAPER_NAME.test(name)) return false;
  try {
    await unlink(path.join(wallpaperDirectory(), name));
    await unlink(path.join(wallpaperDirectory(), THUMB_DIRECTORY, name)).catch(() => {});
    return true;
  } catch {
    return false;
  }
}

export async function readCustomWallpaper(name: string, thumb = false) {
  if (!WALLPAPER_NAME.test(name)) return null;
  const directory = wallpaperDirectory();
  try {
    if (!thumb) return await readFile(path.join(directory, name));
    const saved = await readFile(path.join(directory, THUMB_DIRECTORY, name)).catch(() => null);
    if (saved) return saved;
    // Uploaded before thumbnails were saved: make it once and keep it.
    const made = await makeThumb(await readFile(path.join(directory, name)));
    await mkdir(path.join(directory, THUMB_DIRECTORY), { recursive: true });
    await writeFile(path.join(directory, THUMB_DIRECTORY, name), made);
    return made;
  } catch {
    return null;
  }
}
