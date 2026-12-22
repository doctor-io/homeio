import "server-only";

import sharp from "sharp";

// Its cache goes by file name: an edited WebP came out as its old version.
sharp.cache(false);

const SIZE = 480;
/** Decoding is heavy: a folder of photos must not take every core of a small server. */
const MAX_AT_ONCE = 2;

let active = 0;
const waiting: (() => void)[] = [];

/**
 * A small WebP of a picture, for the Files grid. Null when sharp cannot read it
 * (a BMP, a damaged file) or when the browser has stopped waiting for it.
 *
 * Not kept on disk: the browser caches it, and nothing is left behind of a deleted picture.
 */
export async function imageThumb(file: string, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer> | null> {
  if (active >= MAX_AT_ONCE) await new Promise<void>((resolve) => waiting.push(resolve));
  else active += 1;
  try {
    if (signal?.aborted) return null;
    const image = await sharp(file, { failOn: "none", limitInputPixels: 200_000_000 })
      .rotate()
      .resize(SIZE, SIZE, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 72 })
      .toBuffer();
    return new Uint8Array(image);
  } catch {
    return null;
  } finally {
    // The place goes straight to the next in line, so `active` does not move.
    const next = waiting.shift();
    if (next) next();
    else active -= 1;
  }
}
