import "server-only";

import { randomUUID } from "node:crypto";
import { cp, lstat, rename, rm } from "node:fs/promises";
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

/** Moves to a path that is free; between two disks, the source goes only once its copy is whole. */
export async function moveEntry(source: string, destination: string) {
  try {
    await rename(source, destination);
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
  }
  await copyEntry(source, destination, { preserveTimestamps: true });
  await rm(source, { recursive: true, force: true });
}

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
