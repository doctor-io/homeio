import "server-only";

import { lstat } from "node:fs/promises";
import { eq } from "drizzle-orm";
import { db } from "@/lib/server/db/drizzle";
import { filesFavorites, users } from "@/lib/server/db/schema";
import { resolvePathWithinFilesRoot } from "@/lib/server/modules/files/path-resolver";

/** What a new person sees under Favorites, after Data (which is always there). "Download" reads as Downloads. */
export const DEFAULT_FAVORITES = ["Media", "Pictures", "Documents", "Download", "Backups"];

const MAX_FAVORITES = 100;

export class FavoritesError extends Error {
  readonly code = "invalid_favorite";
  readonly statusCode = 400;
}

async function readStored(userId: string): Promise<string[]> {
  const rows = await db.select({ paths: filesFavorites.paths }).from(filesFavorites).where(eq(filesFavorites.userId, userId));
  return rows[0]?.paths ?? DEFAULT_FAVORITES;
}

async function writeStored(userId: string, paths: string[]) {
  await db
    .insert(filesFavorites)
    .values({ userId, paths })
    .onConflictDoUpdate({ target: filesFavorites.userId, set: { paths, updatedAt: new Date() } });
}

/** The folder's path from the root of Data, or null when it is not a folder there now (gone, in the Trash, a file, a link). */
async function existingFolder(pathValue: string): Promise<string | null> {
  try {
    const resolved = await resolvePathWithinFilesRoot({ inputPath: pathValue, allowHiddenSegments: true, allowMissingLeaf: true });
    if (!resolved.exists || resolved.segments[0] === "Trash") return null;
    const info = await lstat(resolved.absolutePath);
    return info.isDirectory() && !info.isSymbolicLink() ? resolved.relativePath : null;
  } catch {
    return null;
  }
}

/** The person's favorites that are folders today, in their order. One in the Trash comes back when it is restored. */
export async function listFavorites(userId: string): Promise<string[]> {
  const stored = await readStored(userId);
  const found = await Promise.all(stored.map(existingFolder));
  return found.filter((value): value is string => value !== null);
}

/** Replaces the list (adding, removing and reordering are all this). Favorites hidden because they are gone for now are kept. */
export async function saveFavorites(userId: string, input: string[]): Promise<string[]> {
  if (input.length > MAX_FAVORITES) throw new FavoritesError(`Favorites hold at most ${MAX_FAVORITES} folders`);
  const next: string[] = [];
  for (const value of input) {
    const folder = await existingFolder(value);
    if (!folder) throw new FavoritesError(`“${value}” is not a folder in Data`);
    if (!next.includes(folder)) next.push(folder);
  }
  for (const stored of await readStored(userId)) {
    if (!next.includes(stored) && !(await existingFolder(stored))) next.push(stored);
  }
  await writeStored(userId, next);
  return listFavorites(userId);
}

function isAtOrUnder(pathValue: string, folder: string) {
  return pathValue === folder || pathValue.startsWith(`${folder}/`);
}

/** The list after a folder moved: it and the folders inside it take the new path. */
export function movedPaths(paths: string[], fromPath: string, toPath: string) {
  return paths.map((value) => (isAtOrUnder(value, fromPath) ? toPath + value.slice(fromPath.length) : value));
}

/** The list without deleted folders and the folders inside them. */
export function withoutDeleted(paths: string[], deletedPaths: string[]) {
  return paths.filter((value) => !deletedPaths.some((deleted) => isAtOrUnder(value, deleted)));
}

/** Applies a change to every person's list, the default list included, and saves only the lists it changed. */
async function rewriteAll(change: (paths: string[]) => string[]) {
  const rows = await db
    .select({ userId: users.id, paths: filesFavorites.paths })
    .from(users)
    .leftJoin(filesFavorites, eq(filesFavorites.userId, users.id));
  for (const row of rows) {
    const current = row.paths ?? DEFAULT_FAVORITES;
    const next = change(current);
    if (next.length !== current.length || next.some((value, index) => value !== current[index])) {
      await writeStored(row.userId, next);
    }
  }
}

/** A favorite follows its folder, or a folder above it, when it is moved or renamed. */
export async function moveFavorites(fromPath: string, toPath: string) {
  await rewriteAll((paths) => movedPaths(paths, fromPath, toPath));
}

/** A folder deleted for good leaves Favorites, with the folders inside it. */
export async function forgetFavorites(deletedPaths: string[]) {
  if (deletedPaths.length === 0) return;
  await rewriteAll((paths) => withoutDeleted(paths, deletedPaths));
}
