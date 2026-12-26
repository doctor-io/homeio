import "server-only";

import { randomUUID } from "node:crypto";
import { cp, lstat, readdir, rename, rm, statfs } from "node:fs/promises";
import path from "node:path";

/** Copies to a path that is free. A copy that stops halfway (disk full, drive unplugged) leaves nothing behind. */
export async function copyEntry(source: string, destination: string, options: { preserveTimestamps?: boolean } = {}) {
  try {
    await cp(source, destination, { recursive: true, force: false, errorOnExist: true, ...options });
  } catch (error) {
    // Something else took the name meanwhile: not ours to remove.
    if (!String((error as NodeJS.ErrnoException).code).endsWith("EEXIST")) {
      await rm(destination, { recursive: true, force: true }).catch(() => undefined);
    }
    throw error;
  }
}

async function sizeOf(entry: string): Promise<number> {
  const info = await lstat(entry);
  if (!info.isDirectory()) return info.size;
  let total = 0;
  for (const name of await readdir(entry)) total += await sizeOf(path.join(entry, name));
  return total;
}

/** Refuses before copying anything, rather than once the disk is full. */
async function ensureRoom(source: string, folder: string, keepFreeBytes: number) {
  const space = await statfs(folder);
  // Some network and FUSE mounts report no blocks at all: unknown, not full.
  if (space.blocks === 0) return;
  if ((await sizeOf(source)) + keepFreeBytes > space.bavail * space.bsize) {
    throw Object.assign(new Error("Not enough room on the disk it goes to"), { code: "ENOSPC" });
  }
}

/** Destinations of the moves under way. In lower case: exFAT and NTFS ignore case. */
const taken = new Set<string>();

/**
 * Moves to a path that is free; between two disks, the source goes only once
 * its copy is whole. `keepFreeBytes` is what the copy must leave on that disk.
 *
 * Fails with EEXIST when the path is not free: `rename` replaces what is there
 * without a word, so of two moves to one name at once, one file was lost.
 */
export async function moveEntry(source: string, destination: string, options: { keepFreeBytes?: number } = {}) {
  const exists = () => Object.assign(new Error("Destination already exists"), { code: "EEXIST" });
  const key = destination.toLowerCase();
  if (taken.has(key)) throw exists();
  // Taken before looking: whoever had it before has finished, and is seen.
  taken.add(key);
  try {
    if (await lstat(destination).catch(() => null)) throw exists();
    await moveToFreePath(source, destination, options.keepFreeBytes ?? 0);
  } finally {
    taken.delete(key);
  }
}

async function moveToFreePath(source: string, destination: string, keepFreeBytes: number) {
  try {
    await rename(source, destination);
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
  }
  await ensureRoom(source, path.dirname(destination), keepFreeBytes);
  await copyEntry(source, destination, { preserveTimestamps: true });
  await rm(source, { recursive: true, force: true });
}

/** For EBUSY: Linux refuses to rename or move a folder a drive is mounted on. */
export const FOLDER_IN_USE = "This folder is in use. If a drive is mounted on it, unmount it in Disks first.";

/** Is `child` somewhere inside `parent`? Both absolute. */
export function isInside(parent: string, child: string) {
  return child.startsWith(`${parent}${path.sep}`);
}

/**
 * Puts something else at `target`. What is there now is set aside, and deleted
 * only once `put` has worked: deleted first, a full disk or a missing source
 * lost both the old and the new.
 */
export async function replaceEntry(target: string, put: () => Promise<void>) {
  const aside = path.join(path.dirname(target), `.homeio-replaced-${randomUUID()}`);
  await rename(target, aside);
  try {
    await put();
  } catch (error) {
    const taken = await lstat(target).then(() => true, () => false);
    if (!taken) await rename(aside, target);
    throw error;
  }
  await rm(aside, { recursive: true, force: true }).catch(() => undefined);
}
