import "server-only";

import { withImage } from "@/lib/server/platform/image";

const SIZE = 480;
/** Decoding is heavy: a folder of photos must not take every core of a small server. */
const MAX_AT_ONCE = 2;

let active = 0;
const waiting: (() => void)[] = [];

/**
 * A small WebP of a picture, for the Files grid, or a large one to look at a HEIC. Null when sharp cannot read it
 * (a BMP, a damaged file) or when the browser has stopped waiting for it.
 *
 * Not kept on disk: the browser caches it, and nothing is left behind of a deleted picture.
 */
export async function imageThumb(file: string, signal?: AbortSignal, size = SIZE): Promise<Uint8Array<ArrayBuffer> | null> {
  if (active >= MAX_AT_ONCE) await new Promise<void>((resolve) => waiting.push(resolve));
  else active += 1;
  try {
    if (signal?.aborted) return null;
    const small = await withImage(file, (image) =>
      image.resize(size, size, { fit: "inside", withoutEnlargement: true }).webp({ quality: size > SIZE ? 82 : 72 }).toBuffer(),
    );
    return new Uint8Array(small);
  } catch {
    return null;
  } finally {
    // The place goes straight to the next in line, so `active` does not move.
    const next = waiting.shift();
    if (next) next();
    else active -= 1;
  }
}
