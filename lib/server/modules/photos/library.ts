import "server-only";

import { randomUUID } from "node:crypto";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import exif from "exif-reader";
import sharp from "sharp";
import { and, desc, eq, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { hasLightVideo, prepareLightVideos, removeLightVideo } from "@/lib/server/modules/photos/light-videos";
import { placeName } from "@/lib/server/modules/photos/places";
import { db } from "@/lib/server/db/drizzle";
import { photoAlbumItems, photos } from "@/lib/server/db/schema";
import { logServerAction } from "@/lib/server/logging/logger";
import { resolvePathWithinFilesRoot } from "@/lib/server/modules/files/path-resolver";
import { hasHeicTool, withImage } from "@/lib/server/platform/image";
import { hasVideoTools, probeVideo, videoFrame } from "@/lib/server/platform/media";
import { resolveStoreStacksRoot } from "@/lib/server/storage/data-root";
import type { PhotoItem, PhotoLibraryStatus } from "@/lib/shared/contracts/photos";
import { isHeic } from "@/lib/shared/media-types";

// Its cache goes by file name: an edited WebP came out as its old version.
sharp.cache(false);

/**
 * The Photos app's library: every picture and video under the Files root's
 * Pictures folder (where Camera backup and Import photos put them). A scan
 * reads what changed (size or date), takes the date, size, place and camera
 * from EXIF, and makes a small WebP thumbnail with sharp. Originals are never
 * touched.
 */

const IMAGE = /\.(jpe?g|png|webp|gif|avif|tiff?|heic|heif)$/i;
const VIDEO = /\.(mp4|mov|m4v|webm|mkv|3gp)$/i;
const LIBRARY = "Pictures";
// ponytail: walks at most 100k files per scan; a larger library is indexed over several scans.
const MAX_FILES = 100_000;
const THUMB = 480;
const PREVIEW = 2048;
const KEEP_MISSING_MS = 90 * 24 * 60 * 60_000;

export const thumbsDir = () => path.join(resolveStoreStacksRoot(), ".photos", "thumbs");
export const previewsDir = () => path.join(resolveStoreStacksRoot(), ".photos", "previews");

type Found = { absolute: string; relative: string; size: number; mtime: Date };

async function walk(root: string, rootRelative: string, dir: string, out: Found[]) {
  if (out.length >= MAX_FILES) return;
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (out.length >= MAX_FILES) return;
    if (entry.name.startsWith(".")) continue;
    const absolute = path.join(dir, entry.name);
    if (entry.isDirectory()) await walk(root, rootRelative, absolute, out);
    else if (entry.isFile() && (IMAGE.test(entry.name) || VIDEO.test(entry.name))) {
      const info = await stat(absolute).catch(() => null);
      if (info) out.push({ absolute, relative: path.posix.join(rootRelative, path.relative(root, absolute).split(path.sep).join("/")), size: info.size, mtime: info.mtime });
    }
  }
}

/** [degrees, minutes, seconds] + "N"/"S" → signed decimal degrees. */
export function gpsToDecimal(value: unknown, ref: unknown): number | null {
  if (!Array.isArray(value) || value.length < 3) return null;
  const [d, m, s] = value.map(Number);
  if (![d, m, s].every(Number.isFinite)) return null;
  const decimal = d + m / 60 + s / 3600;
  return ref === "S" || ref === "W" ? -decimal : decimal;
}

function exposureText(photo: Record<string, unknown>) {
  const parts: string[] = [];
  if (typeof photo.FNumber === "number") parts.push(`f/${Number(photo.FNumber.toFixed(1))}`);
  if (typeof photo.ExposureTime === "number") parts.push(photo.ExposureTime >= 1 ? `${photo.ExposureTime} s` : `1/${Math.round(1 / photo.ExposureTime)} s`);
  const iso = photo.ISOSpeedRatings ?? photo.PhotographicSensitivity;
  if (typeof iso === "number") parts.push(`ISO ${iso}`);
  return parts.length ? parts.join(" · ") : null;
}

/** What EXIF says, read through sharp; nothing for a video or a file sharp cannot open. */
export async function readMetadata(file: string) {
  const meta = await sharp(file, { failOn: "none" }).metadata();
  const rotated = (meta.orientation ?? 1) >= 5;
  const out = {
    width: (rotated ? meta.height : meta.width) ?? null,
    height: (rotated ? meta.width : meta.height) ?? null,
    takenAt: null as Date | null,
    lat: null as number | null,
    lon: null as number | null,
    camera: null as string | null,
    exposure: null as string | null,
  };
  if (!meta.exif) return out;
  try {
    const tags = exif(meta.exif) as unknown as { Image?: Record<string, unknown>; Photo?: Record<string, unknown>; GPSInfo?: Record<string, unknown> };
    const original = tags.Photo?.DateTimeOriginal ?? tags.Image?.DateTime;
    if (original instanceof Date && !Number.isNaN(original.getTime())) out.takenAt = original;
    out.lat = gpsToDecimal(tags.GPSInfo?.GPSLatitude, tags.GPSInfo?.GPSLatitudeRef);
    out.lon = gpsToDecimal(tags.GPSInfo?.GPSLongitude, tags.GPSInfo?.GPSLongitudeRef);
    const make = String(tags.Image?.Make ?? "").trim();
    const model = String(tags.Image?.Model ?? "").trim();
    // The model alone, as the board shows it ("Pixel 8", "iPhone 15"); the make only when there is no model.
    out.camera = model || make || null;
    out.exposure = tags.Photo ? exposureText(tags.Photo) : null;
  } catch {
    // Damaged EXIF: the file's own date stands in.
  }
  return out;
}

/** "+48.6124+002.2667/" (ISO 6709, what a phone writes in a video) → signed degrees. */
export function iso6709(value: unknown) {
  const match = typeof value === "string" ? /^([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)/.exec(value) : null;
  if (!match) return null;
  const lat = Number(match[1]);
  const lon = Number(match[2]);
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}

/** A video's date, turned size and place, read with ffprobe. */
export async function readVideoMetadata(file: string) {
  const probe = await probeVideo(file);
  const stream = probe.streams?.[0];
  const tags = probe.format?.tags ?? {};
  const rotation = Number(stream?.side_data_list?.find((d) => d.rotation != null)?.rotation ?? stream?.tags?.rotate ?? 0);
  const turned = Math.abs(rotation) % 180 === 90;
  const taken = tags.creation_time ? new Date(tags.creation_time) : null;
  const place = iso6709(tags.location ?? tags["com.apple.quicktime.location.ISO6709"]);
  return {
    width: (turned ? stream?.height : stream?.width) ?? null,
    height: (turned ? stream?.width : stream?.height) ?? null,
    // A camera whose clock was never set writes 1970 (or 1904): the file's date is better.
    takenAt: taken && taken.getUTCFullYear() > 1990 ? taken : null,
    lat: place?.lat ?? null,
    lon: place?.lon ?? null,
    camera: tags["com.apple.quicktime.model"] ?? null,
    exposure: null,
  };
}

async function makeVideoThumb(file: string, id: string) {
  await mkdir(thumbsDir(), { recursive: true });
  const frame = path.join(thumbsDir(), `${id}.frame.jpg`);
  try {
    await videoFrame(file, frame);
    await makeThumb(frame, id);
  } finally {
    await rm(frame, { force: true });
  }
}

async function makeThumb(file: string, id: string) {
  await mkdir(thumbsDir(), { recursive: true });
  await withImage(file, (image) =>
    image
      .resize(THUMB, THUMB, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 72 })
      .toFile(path.join(thumbsDir(), `${id}.webp`)),
  );
}

type ScanState = { running: Promise<void> | null; lastScanAt: Date | null; progress: { done: number; total: number }; heicRetried?: boolean };
// On globalThis: the timer (instrumentation.ts) and the routes each load their own copy of this module.
const shared = globalThis as { __homeioPhotoScan?: ScanState };
const scan = (shared.__homeioPhotoScan ??= { running: null, lastScanAt: null, progress: { done: 0, total: 0 } });

type KnownPhoto = { id: string; path: string; missingSince: Date | null };

/** What to do with the rows of a finished scan: hide the ones not found, show the ones back, forget the long gone. */
export function sortMissing(known: KnownPhoto[], present: Set<string>, now = Date.now()) {
  const missing = known.filter((row) => !present.has(row.path));
  const expired = (row: KnownPhoto) => row.missingSince !== null && now - row.missingSince.getTime() > KEEP_MISSING_MS;
  return {
    hide: missing.filter((row) => !row.missingSince).map((row) => row.id),
    show: known.filter((row) => row.missingSince && present.has(row.path)).map((row) => row.id),
    forget: missing.filter(expired).map((row) => row.id),
  };
}

/**
 * Not found is not always deleted: an unplugged drive empties the folder too,
 * and dropping its photos at once lost their favorites and albums for good.
 */
async function reconcileMissing(known: KnownPhoto[], present: Set<string>, partial: boolean) {
  const { hide, show, forget } = sortMissing(known, present);
  const mark = async (ids: string[], missingSince: Date | null) => {
    for (let i = 0; i < ids.length; i += 1000) {
      await db.update(photos).set({ missingSince }).where(inArray(photos.id, ids.slice(i, i + 1000)));
    }
  };
  await mark(show, null);
  // Not everything was looked at, so not found means nothing.
  if (partial) return;
  await mark(hide, new Date());
  for (const id of forget) {
    await db.delete(photos).where(eq(photos.id, id));
    await rm(path.join(thumbsDir(), `${id}.webp`), { force: true });
    await rm(path.join(previewsDir(), `${id}.webp`), { force: true });
    await removeLightVideo(id);
  }
}

async function scanOnce() {
  const root = await resolvePathWithinFilesRoot({ inputPath: LIBRARY, allowMissingLeaf: true });
  await mkdir(root.absolutePath, { recursive: true });
  const found: Found[] = [];
  await walk(root.absolutePath, root.relativePath, root.absolutePath, found);
  const known = new Map(
    (await db.select({ id: photos.id, path: photos.path, sizeBytes: photos.sizeBytes, mtime: photos.mtime, isVideo: photos.isVideo, width: photos.width, missingSince: photos.missingSince, hasThumb: photos.hasThumb }).from(photos)).map((row) => [row.path, row]),
  );
  const videoTools = await hasVideoTools();
  // HEIC photos left without a picture are tried again once per start, as soon as the tool is here.
  const retryHeic = !scan.heicRetried && (await hasHeicTool());
  const changed = found.filter((f) => {
    const row = known.get(f.relative);
    // A video indexed without ffprobe (no size) is read again once the tools are here.
    return !row || row.sizeBytes !== f.size || row.mtime.getTime() !== f.mtime.getTime() || (videoTools && row.isVideo && row.width == null) || (retryHeic && !row.hasThumb && isHeic(f.relative));
  });
  scan.progress = { done: 0, total: changed.length };

  for (const file of changed) {
    const id = known.get(file.relative)?.id ?? randomUUID();
    const isVideo = VIDEO.test(file.relative);
    const meta = isVideo ? (videoTools ? await readVideoMetadata(file.absolute).catch(() => null) : null) : await readMetadata(file.absolute).catch(() => null);
    let hasThumb = false;
    if (meta) hasThumb = await (isVideo ? makeVideoThumb : makeThumb)(file.absolute, id).then(() => true, () => false);
    const place = meta?.lat != null && meta.lon != null ? await placeName(meta.lat, meta.lon).catch(() => null) : null;
    const row = {
      id,
      place,
      path: file.relative,
      sizeBytes: file.size,
      mtime: file.mtime,
      takenAt: meta?.takenAt ?? file.mtime,
      width: meta?.width ?? null,
      height: meta?.height ?? null,
      isVideo,
      lat: meta?.lat ?? null,
      lon: meta?.lon ?? null,
      camera: meta?.camera ?? null,
      exposure: meta?.exposure ?? null,
      hasThumb,
      indexedAt: new Date(),
    };
    await db.insert(photos).values(row).onConflictDoUpdate({ target: photos.path, set: row });
    scan.progress.done += 1;
  }

  // Photos indexed before places existed get theirs (a grid lookup, cheap to retry when none is near).
  const unplaced = await db.select({ id: photos.id, lat: photos.lat, lon: photos.lon }).from(photos).where(and(isNotNull(photos.lat), isNull(photos.place))).limit(5000);
  for (const row of unplaced) {
    const place = await placeName(row.lat!, row.lon!).catch(() => null);
    if (place) await db.update(photos).set({ place }).where(eq(photos.id, row.id));
  }

  await reconcileMissing([...known.values()], new Set(found.map((f) => f.relative)), found.length >= MAX_FILES);
  scan.lastScanAt = new Date();
  if (retryHeic) scan.heicRetried = true;
  if (changed.length) logServerAction({ level: "info", layer: "service", action: "photos.scan", status: "success", message: `Indexed ${changed.length} photos` });
}

/** One scan at a time; a second call waits for the one running. */
export function scanLibrary() {
  if (!scan.running) {
    scan.running = scanOnce()
      .catch((error) => logServerAction({ level: "warn", layer: "service", action: "photos.scan", status: "error", message: "Photo scan failed", error }))
      .finally(() => {
        scan.running = null;
        // Not waited for: it can take hours, and scans go on meanwhile.
        void prepareLightVideos();
      });
  }
  return scan.running;
}

/** A scan unless one ran in the last minute: opening Photos shows what the phone just sent. */
export function scanIfStale() {
  if (!scan.lastScanAt || Date.now() - scan.lastScanAt.getTime() > 60_000) void scanLibrary();
}

let timer: NodeJS.Timeout | null = null;
export function startPhotoLibrary() {
  if (timer) return;
  setTimeout(() => void scanLibrary(), 30_000).unref();
  timer = setInterval(() => void scanLibrary(), 10 * 60_000);
  timer.unref();
}

export async function libraryStatus(): Promise<PhotoLibraryStatus> {
  const [counts] = await db
    .select({ photos: sql<number>`count(*) filter (where not ${photos.isVideo})::int`, videos: sql<number>`count(*) filter (where ${photos.isVideo})::int`, favorites: sql<number>`count(*) filter (where ${photos.favorite})::int` })
    .from(photos)
    .where(isNull(photos.missingSince));
  return { photos: counts?.photos ?? 0, videos: counts?.videos ?? 0, favorites: counts?.favorites ?? 0, scanning: scan.running !== null, done: scan.progress.done, total: scan.progress.total, lastScanAt: scan.lastScanAt?.toISOString() ?? null };
}

const toItem = async (row: typeof photos.$inferSelect): Promise<PhotoItem> => ({
  id: row.id,
  path: row.path,
  name: path.posix.basename(row.path),
  takenAt: row.takenAt.toISOString(),
  width: row.width,
  height: row.height,
  isVideo: row.isVideo,
  favorite: row.favorite,
  place: row.place,
  lat: row.lat,
  lon: row.lon,
  camera: row.camera,
  exposure: row.exposure,
  sizeBytes: row.sizeBytes,
  hasThumb: row.hasThumb,
  hasLightVideo: row.isVideo && (await hasLightVideo(row)),
});

/** Newest first, a page at a time: `before` is the takenAt of the last one shown. */
export async function listPhotos(input: { before?: string | null; limit?: number; filter?: "all" | "favorites" | "videos"; album?: string | null; ids?: string[] }) {
  const limit = Math.min(Math.max(input.limit ?? 200, 1), 500);
  const where = [
    isNull(photos.missingSince),
    input.ids?.length ? inArray(photos.id, input.ids.slice(0, 500)) : undefined,
    input.before ? lt(photos.takenAt, new Date(input.before)) : undefined,
    input.filter === "favorites" ? eq(photos.favorite, true) : undefined,
    input.filter === "videos" ? eq(photos.isVideo, true) : undefined,
    input.album ? inArray(photos.id, db.select({ id: photoAlbumItems.photoId }).from(photoAlbumItems).where(eq(photoAlbumItems.albumId, input.album))) : undefined,
  ].filter(Boolean);
  const rows = await db.select().from(photos).where(and(...where)).orderBy(desc(photos.takenAt), desc(photos.id)).limit(limit);
  return Promise.all(rows.map(toItem));
}

/** Every photo with a place, for the map: id and position only, newest first. */
export async function mapPoints() {
  // ponytail: 20k points sent at once; tile or cluster on the server past that.
  return db
    .select({ id: photos.id, lat: photos.lat, lon: photos.lon, place: photos.place })
    .from(photos)
    .where(and(isNotNull(photos.lat), isNotNull(photos.lon), isNull(photos.missingSince)))
    .orderBy(desc(photos.takenAt))
    .limit(20_000) as Promise<{ id: string; lat: number; lon: number; place: string | null }[]>;
}

export async function getPhoto(id: string) {
  const [row] = await db.select().from(photos).where(eq(photos.id, id)).limit(1);
  return row ? toItem(row) : null;
}

export async function setFavorite(id: string, favorite: boolean) {
  await db.update(photos).set({ favorite }).where(eq(photos.id, id));
  return getPhoto(id);
}

/** The original's absolute path, checked to still be inside the Files root. */
export async function originalPath(id: string) {
  const photo = await getPhoto(id);
  if (!photo) return null;
  const resolved = await resolvePathWithinFilesRoot({ inputPath: photo.path });
  return { photo, absolute: resolved.absolutePath };
}

/** A large WebP for the viewer (browsers cannot show HEIC or TIFF), kept until a scan finds the photo changed. */
export async function previewFile(id: string) {
  const file = path.join(previewsDir(), `${id}.webp`);
  const madeAt = await stat(file).then((info) => info.mtime, () => null);
  const [row] = await db.select({ indexedAt: photos.indexedAt }).from(photos).where(eq(photos.id, id)).limit(1);
  if (madeAt && row && madeAt >= row.indexedAt) return file;
  const original = await originalPath(id);
  if (!original || original.photo.isVideo) return null;
  await mkdir(previewsDir(), { recursive: true });
  await withImage(original.absolute, (image) =>
    image.resize(PREVIEW, PREVIEW, { fit: "inside", withoutEnlargement: true }).webp({ quality: 82 }).toFile(file),
  );
  return file;
}
