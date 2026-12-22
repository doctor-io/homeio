import "server-only";

import { randomUUID } from "node:crypto";
import { mkdir, stat } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/server/db/drizzle";
import { photoEmbeddings, photoFaces, photoPeople, photos } from "@/lib/server/db/schema";
import { logServerAction } from "@/lib/server/logging/logger";
import { listPhotos, originalPath, thumbsDir } from "@/lib/server/modules/photos/library";
import { analyzeImage, encodeText, mlState, startMl, stopMl } from "@/lib/server/modules/photos/ml";
import { readSetting, writeSetting } from "@/lib/server/modules/system/settings-store";
import type { PhotoItem, PhotoPerson, PhotoSmartStatus } from "@/lib/shared/contracts/photos";

/**
 * Faces and search by content. A worker sends each photo (as a 1440 px JPEG)
 * to the photo model once, keeps its CLIP vector and its faces, and groups
 * faces into people: a face joins the person whose faces it is closest to,
 * or starts a new one once three alike faces have nobody.
 */

const SEND_SIZE = 1440;
const SAME_PERSON = 0.5; // cosine distance, as Immich uses
const MIN_FACES = 3;
const BATCH = 20;

type SmartState = { working: boolean; lastError: string | null; vectors: { ids: string[]; data: Float32Array[] } | null };
// On globalThis: the timer (instrumentation.ts) and the routes each load their own copy of this module.
const shared = globalThis as { __homeioPhotoSmart?: SmartState };
const smart = (shared.__homeioPhotoSmart ??= { working: false, lastError: null, vectors: null });

export function cosineDistance(a: ArrayLike<number>, b: ArrayLike<number>) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return 1 - dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
}

export async function smartEnabled() {
  return (await readSetting("photosMlEnabled")) === true;
}

export async function setSmart(enabled: boolean) {
  await writeSetting("photosMlEnabled", enabled);
  if (enabled) {
    void startMl()
      .then(() => void runWorker())
      .catch((error) => (smart.lastError = error instanceof Error ? error.message : String(error)));
  } else {
    await stopMl().catch(() => undefined);
  }
  return smartStatus();
}

export async function smartStatus(): Promise<PhotoSmartStatus> {
  const enabled = await smartEnabled();
  const [counts] = await db
    .select({ total: sql<number>`count(*) filter (where not ${photos.isVideo} and ${photos.hasThumb})::int`, done: sql<number>`count(*) filter (where ${photos.mlDone})::int` })
    .from(photos)
    .where(isNull(photos.missingSince));
  return { enabled, model: enabled ? await mlState() : "absent", done: counts?.done ?? 0, total: counts?.total ?? 0, working: smart.working, error: smart.lastError };
}

/** Assigns new faces to people; called after each batch. */
async function cluster() {
  const faces = await db.select({ id: photoFaces.id, personId: photoFaces.personId, embedding: photoFaces.embedding }).from(photoFaces);
  const known = faces.filter((f) => f.personId);
  const loose = faces.filter((f) => !f.personId);
  for (const face of loose) {
    let best: { personId: string; d: number } | null = null;
    for (const other of known) {
      const d = cosineDistance(face.embedding, other.embedding);
      if (d < SAME_PERSON && (!best || d < best.d)) best = { personId: other.personId!, d };
    }
    if (best) {
      await db.update(photoFaces).set({ personId: best.personId }).where(eq(photoFaces.id, face.id));
      known.push({ ...face, personId: best.personId });
      continue;
    }
    const alike = loose.filter((other) => !other.personId && other.id !== face.id && cosineDistance(face.embedding, other.embedding) < SAME_PERSON);
    if (alike.length + 1 >= MIN_FACES) {
      const personId = randomUUID();
      await db.insert(photoPeople).values({ id: personId, coverFaceId: face.id });
      const ids = [face.id, ...alike.map((f) => f.id)];
      await db.update(photoFaces).set({ personId }).where(inArray(photoFaces.id, ids));
      for (const f of [face, ...alike]) {
        f.personId = personId;
        known.push(f);
      }
    }
  }
}

async function analyzeOne(photo: { id: string }) {
  const original = await originalPath(photo.id);
  if (!original) return;
  const image = await sharp(original.absolute, { failOn: "none", limitInputPixels: 200_000_000 })
    .rotate()
    .resize(SEND_SIZE, SEND_SIZE, { fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 88 })
    .toBuffer();
  const result = await analyzeImage(image);
  await db.insert(photoEmbeddings).values({ photoId: photo.id, clip: result.clip }).onConflictDoUpdate({ target: photoEmbeddings.photoId, set: { clip: result.clip } });
  await db.delete(photoFaces).where(eq(photoFaces.photoId, photo.id));
  for (const face of result.faces) {
    const { x1, y1, x2, y2 } = face.boundingBox;
    await db.insert(photoFaces).values({
      id: randomUUID(),
      photoId: photo.id,
      x1: x1 / result.width,
      y1: y1 / result.height,
      x2: x2 / result.width,
      y2: y2 / result.height,
      score: face.score,
      embedding: face.embedding,
    });
  }
  await db.update(photos).set({ mlDone: true }).where(eq(photos.id, photo.id));
}

/** Works through photos not read yet, a batch at a time, while the feature is on. */
export async function runWorker() {
  if (smart.working || !(await smartEnabled())) return;
  smart.working = true;
  try {
    for (;;) {
      if ((await mlState()) !== "ready") break;
      const batch = await db.select({ id: photos.id }).from(photos).where(and(eq(photos.mlDone, false), eq(photos.isVideo, false), eq(photos.hasThumb, true), isNull(photos.missingSince))).orderBy(asc(photos.takenAt)).limit(BATCH);
      if (!batch.length) break;
      for (const photo of batch) {
        try {
          await analyzeOne(photo);
        } catch (error) {
          smart.lastError = error instanceof Error ? error.message : String(error);
          // A photo the model cannot read is not retried forever.
          await db.update(photos).set({ mlDone: true }).where(eq(photos.id, photo.id));
        }
      }
      await cluster();
      smart.vectors = null;
      if (!(await smartEnabled())) break;
    }
    smart.lastError = null;
  } catch (error) {
    smart.lastError = error instanceof Error ? error.message : String(error);
    logServerAction({ level: "warn", layer: "service", action: "photos.smart", status: "error", message: "Photo model worker stopped", error });
  } finally {
    smart.working = false;
  }
}

let timer: NodeJS.Timeout | null = null;
export function startSmartWorker() {
  if (timer) return;
  timer = setInterval(() => void runWorker(), 60_000);
  timer.unref();
}

async function loadVectors() {
  if (smart.vectors) return smart.vectors;
  const rows = await db.select().from(photoEmbeddings);
  smart.vectors = { ids: rows.map((r) => r.photoId), data: rows.map((r) => Float32Array.from(r.clip)) };
  return smart.vectors;
}

/**
 * Photos matching words, best first: what is in them (CLIP), plus a place or
 * a person's name that contains the words.
 */
export async function searchPhotos(query: string): Promise<PhotoItem[]> {
  const q = query.trim();
  if (!q) return [];
  const like = `%${q.replace(/[%_]/g, "")}%`;
  const byPlace = await db.select({ id: photos.id }).from(photos).where(sql`${photos.place} ilike ${like}`).limit(300);
  const byPerson = await db
    .select({ id: photoFaces.photoId })
    .from(photoFaces)
    .innerJoin(photoPeople, eq(photoPeople.id, photoFaces.personId))
    .where(sql`${photoPeople.name} ilike ${like}`)
    .limit(300);
  const exact = new Set([...byPlace, ...byPerson].map((r) => r.id));
  let ranked: string[] = [];
  if ((await smartEnabled()) && (await mlState()) === "ready") {
    const text = await encodeText(q);
    const all = await loadVectors();
    ranked = all.ids
      .map((id, i) => ({ id, d: cosineDistance(text, all.data[i]!) }))
      .filter((r) => r.d < 0.8)
      .sort((a, b) => a.d - b.d)
      .slice(0, 200)
      .map((r) => r.id);
  }
  const ids = [...exact, ...ranked.filter((id) => !exact.has(id))].slice(0, 300);
  if (!ids.length) return [];
  const items = await listPhotos({ ids, limit: 500 });
  const order = new Map(ids.map((id, i) => [id, i]));
  return items.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
}

export async function listPeople(includeHidden = false): Promise<PhotoPerson[]> {
  const rows = await db
    .select({ id: photoPeople.id, name: photoPeople.name, hidden: photoPeople.hidden, coverFaceId: photoPeople.coverFaceId, count: sql<number>`count(distinct ${photoFaces.photoId})::int` })
    .from(photoPeople)
    .leftJoin(photoFaces, eq(photoFaces.personId, photoPeople.id))
    .groupBy(photoPeople.id)
    .orderBy(sql`count(distinct ${photoFaces.photoId}) desc`);
  return rows.filter((r) => r.count > 0 && (includeHidden || !r.hidden));
}

export async function updatePerson(id: string, change: { name?: unknown; hidden?: unknown }) {
  const set: Partial<typeof photoPeople.$inferInsert> = {};
  if (change.name !== undefined) set.name = String(change.name).trim().slice(0, 80) || null;
  if (typeof change.hidden === "boolean") set.hidden = change.hidden;
  if (Object.keys(set).length) await db.update(photoPeople).set(set).where(eq(photoPeople.id, id));
}

/** Photos one person is in, newest first. */
export async function personPhotos(id: string) {
  const rows = await db.selectDistinct({ id: photoFaces.photoId }).from(photoFaces).where(eq(photoFaces.personId, id)).limit(500);
  return listPhotos({ ids: rows.map((r) => r.id), limit: 500 });
}

/** People in one photo, for the viewer. */
export async function peopleIn(photoId: string) {
  return db
    .select({ faceId: photoFaces.id, personId: photoFaces.personId, name: photoPeople.name })
    .from(photoFaces)
    .leftJoin(photoPeople, eq(photoPeople.id, photoFaces.personId))
    .where(and(eq(photoFaces.photoId, photoId)));
}

/** A face cropped from its photo, square with some margin, made once. */
export async function faceThumb(faceId: string) {
  const file = path.join(thumbsDir(), "faces", `${faceId}.webp`);
  if (await stat(file).then(() => true, () => false)) return file;
  const [face] = await db.select().from(photoFaces).where(eq(photoFaces.id, faceId)).limit(1);
  if (!face) return null;
  const original = await originalPath(face.photoId);
  if (!original) return null;
  const turned = await sharp(original.absolute, { failOn: "none", limitInputPixels: 200_000_000 }).rotate().toBuffer({ resolveWithObject: true });
  const { width, height } = turned.info;
  const cx = ((face.x1 + face.x2) / 2) * width;
  const cy = ((face.y1 + face.y2) / 2) * height;
  const side = Math.min(Math.max((face.x2 - face.x1) * width, (face.y2 - face.y1) * height) * 1.6, width, height);
  const left = Math.round(Math.min(Math.max(cx - side / 2, 0), width - side));
  const top = Math.round(Math.min(Math.max(cy - side / 2, 0), height - side));
  await mkdir(path.dirname(file), { recursive: true });
  await sharp(turned.data).extract({ left, top, width: Math.round(side), height: Math.round(side) }).resize(192, 192).webp({ quality: 80 }).toFile(file);
  return file;
}

/** Faces with nobody yet are kept; this is only for the count on the People screen. */
export async function unassignedFaces() {
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(photoFaces).where(isNull(photoFaces.personId));
  return row?.n ?? 0;
}
