import "server-only";

import { mkdir, rename, rm, stat, statfs, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { and, desc, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/server/db/drizzle";
import { photos } from "@/lib/server/db/schema";
import { logServerAction } from "@/lib/server/logging/logger";
import { resolvePathWithinFilesRoot } from "@/lib/server/modules/files/path-resolver";
import { hasVideoTools, makeLightVideo, probeVideo, type VideoProbe } from "@/lib/server/platform/media";
import { resolveLightVideosDir } from "@/lib/server/storage/data-root";

/**
 * A 720p copy of each video of Photos, for the viewer: a phone films at 17 to
 * 45 Mbit/s, more than a slow connection carries. Made ahead of time, one at a
 * time, because an old machine cannot convert as fast as the video plays.
 * An empty file means the original is light enough to be played as it is.
 */

/** Above this, the original gets a light copy. */
const LIGHT_BIT_RATE = 2_500_000;
/** The copies are a comfort: they stop well before the disk is full. */
const KEEP_FREE_BYTES = 5 * 1024 ** 3;
const RETRY_FAILED_MS = 24 * 60 * 60_000;

const lightFile = (id: string) => path.join(resolveLightVideosDir(), `${id}.mp4`);

/** Plays in every browser, at a rate a slow connection carries. */
export function isLightAlready(probe: VideoProbe, name: string) {
  const bitRate = Number(probe.format?.bit_rate);
  return probe.streams?.[0]?.codec_name === "h264" && /\.(mp4|m4v|mov)$/i.test(name) && bitRate > 0 && bitRate <= LIGHT_BIT_RATE;
}

type Video = { id: string; indexedAt: Date };

/** The copy's size, or null when there is none for the video as last indexed. */
async function madeSize({ id, indexedAt }: Video) {
  const info = await stat(lightFile(id)).catch(() => null);
  return info && info.mtime >= indexedAt ? info.size : null;
}

export async function hasLightVideo(video: Video) {
  return Boolean(await madeSize(video));
}

/** The light copy to play, or null when only the original can be. */
export async function lightVideo(id: string) {
  const [row] = await db.select({ id: photos.id, indexedAt: photos.indexedAt }).from(photos).where(eq(photos.id, id)).limit(1);
  const size = row ? await madeSize(row) : null;
  return size ? { file: lightFile(id), size } : null;
}

export const removeLightVideo = (id: string) => rm(lightFile(id), { force: true });

// On globalThis: the timer (instrumentation.ts) and the routes each load their own copy of this module.
const shared = globalThis as { __homeioLightVideos?: { preparing: Promise<void> | null; failedAt: Map<string, number> } };
const work = (shared.__homeioLightVideos ??= { preparing: null, failedAt: new Map() });

async function nextVideo() {
  // Asked again for each one, so that what the phone just sent goes first.
  const rows = await db
    .select({ id: photos.id, path: photos.path, indexedAt: photos.indexedAt })
    .from(photos)
    .where(and(eq(photos.isVideo, true), isNull(photos.missingSince)))
    .orderBy(desc(photos.takenAt));
  for (const row of rows) {
    const failed = work.failedAt.get(row.id);
    if (failed && Date.now() - failed < RETRY_FAILED_MS) continue;
    if ((await madeSize(row)) === null) return row;
  }
  return null;
}

async function prepare(video: { id: string; path: string }) {
  const startedAt = new Date();
  const { absolutePath } = await resolvePathWithinFilesRoot({ inputPath: video.path });
  const probe = await probeVideo(absolutePath);
  const part = path.join(resolveLightVideosDir(), `${video.id}.part`);
  try {
    if (isLightAlready(probe, video.path)) await writeFile(part, "");
    else await makeLightVideo(absolutePath, part, probe);
    // Dated from its start: a video edited meanwhile is indexed after it, and done again.
    await utimes(part, startedAt, startedAt);
    await rename(part, lightFile(video.id));
  } finally {
    await rm(part, { force: true });
  }
}

async function prepareAll() {
  if (!(await hasVideoTools())) return;
  await mkdir(resolveLightVideosDir(), { recursive: true });
  for (let video = await nextVideo(); video; video = await nextVideo()) {
    const disk = await statfs(resolveLightVideosDir());
    if (disk.blocks > 0 && disk.bavail * disk.bsize < KEEP_FREE_BYTES) return;
    try {
      await prepare(video);
    } catch (error) {
      work.failedAt.set(video.id, Date.now());
      logServerAction({ level: "warn", layer: "service", action: "photos.light-video", status: "error", message: "No light copy for a video, its original is played", error });
    }
  }
}

/** One run at a time; a second call joins the one running, which also sees the new videos. */
export function prepareLightVideos() {
  work.preparing ??= prepareAll()
    .catch((error) => logServerAction({ level: "warn", layer: "service", action: "photos.light-video", status: "error", message: "Light copies of videos stopped", error }))
    .finally(() => {
      work.preparing = null;
    });
  return work.preparing;
}
