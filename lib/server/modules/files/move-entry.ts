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

/**
 * Moves to a path that is free; between two disks, the source goes only once
 * its copy is whole. `keepFreeBytes` is what the copy must leave on that disk.
 */
export async function moveEntry(source: string, destination: string, { keepFreeBytes = 0 } = {}) {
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
