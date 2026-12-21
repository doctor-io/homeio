import "server-only";

import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/server/db/drizzle";
import { photoAlbumItems, photoAlbums, photos } from "@/lib/server/db/schema";
import type { PhotoAlbum } from "@/lib/shared/contracts/photos";

export class AlbumError extends Error {}

const cleanName = (input: unknown) => {
  const name = String(input ?? "").trim().slice(0, 80);
  if (!name) throw new AlbumError("Give the album a name");
  return name;
};

/** Newest first; the cover is the one chosen, else the newest photo in it. */
export async function listAlbums(): Promise<PhotoAlbum[]> {
  const rows = await db
    .select({
      id: photoAlbums.id,
      name: photoAlbums.name,
      createdAt: photoAlbums.createdAt,
      chosen: photoAlbums.coverPhotoId,
      count: sql<number>`count(${photos.id})::int`,
      newest: sql<string | null>`(array_agg(${photos.id} order by ${photos.takenAt} desc) filter (where ${photos.id} is not null))[1]`,
    })
    .from(photoAlbums)
    .leftJoin(photoAlbumItems, eq(photoAlbumItems.albumId, photoAlbums.id))
    .leftJoin(photos, and(eq(photos.id, photoAlbumItems.photoId), isNull(photos.missingSince)))
    .groupBy(photoAlbums.id)
    .orderBy(desc(photoAlbums.createdAt));
  return rows.map((row) => ({ id: row.id, name: row.name, count: row.count, coverPhotoId: row.chosen ?? row.newest, createdAt: row.createdAt.toISOString() }));
}

export async function createAlbum(input: { name?: unknown; photoIds?: unknown }) {
  const id = randomUUID();
  await db.insert(photoAlbums).values({ id, name: cleanName(input.name) });
  if (Array.isArray(input.photoIds) && input.photoIds.length) await addToAlbum(id, input.photoIds);
  return (await listAlbums()).find((album) => album.id === id)!;
}

export async function renameAlbum(id: string, name: unknown) {
  await db.update(photoAlbums).set({ name: cleanName(name) }).where(eq(photoAlbums.id, id));
}

/** The album only: its photos stay in the library. */
export async function deleteAlbum(id: string) {
  await db.delete(photoAlbums).where(eq(photoAlbums.id, id));
}

export async function addToAlbum(albumId: string, photoIds: unknown[]) {
  const ids = photoIds.filter((x): x is string => typeof x === "string").slice(0, 1000);
  if (!ids.length) return;
  const [album] = await db.select({ id: photoAlbums.id }).from(photoAlbums).where(eq(photoAlbums.id, albumId)).limit(1);
  if (!album) throw new AlbumError("No such album");
  const existing = await db.select({ id: photos.id }).from(photos).where(inArray(photos.id, ids));
  if (!existing.length) return;
  await db
    .insert(photoAlbumItems)
    .values(existing.map((p) => ({ albumId, photoId: p.id })))
    .onConflictDoNothing();
}

export async function removeFromAlbum(albumId: string, photoIds: unknown[]) {
  const ids = photoIds.filter((x): x is string => typeof x === "string");
  if (!ids.length) return;
  await db.delete(photoAlbumItems).where(and(eq(photoAlbumItems.albumId, albumId), inArray(photoAlbumItems.photoId, ids)));
}

/** Albums one photo is in, for the viewer's "In albums". */
export async function albumsOf(photoId: string) {
  return db
    .select({ id: photoAlbums.id, name: photoAlbums.name })
    .from(photoAlbumItems)
    .innerJoin(photoAlbums, eq(photoAlbums.id, photoAlbumItems.albumId))
    .where(eq(photoAlbumItems.photoId, photoId));
}
