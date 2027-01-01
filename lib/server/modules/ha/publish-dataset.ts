import "server-only";

import { lstat, mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

/**
 * Publishing a verified copied folder into its live place during a switch.
 *
 * Normal folders swap by rename: the new tree is built beside the live
 * folder, the old tree is moved aside (kept for manual recovery), and the
 * new tree takes its place.
 *
 * A mounted folder cannot be renamed — in Docker, /DATA and /stacks are
 * volume mounts, and renaming a mount point fails with EBUSY. Those swap
 * in place instead: the new tree is built inside the live folder under a
 * reserved name, old entries move into a reserved kept-aside folder inside
 * the live folder, and new entries move up. Reserved names
 * (.ha-new-<id> / .ha-pre-<id> at the folder root) are excluded from
 * copying by both inventory scanners, so a kept-aside tree left by a
 * crash is never copied back to the other computer.
 */
export const HA_RESERVED_ROOT_ENTRY = /^\.ha-(?:new|pre)-[0-9a-f]{12}(?:-\d+)?$/;

export type DatasetPublishPaths = {
  fresh: string;
  preserved: string;
  inPlace: boolean;
};

/** A folder on a different filesystem than its parent is a mount point. */
export async function datasetPublishPaths(
  live: string,
  prefix: string,
  options: { forceInPlace?: boolean } = {},
): Promise<DatasetPublishPaths> {
  let inPlace = options.forceInPlace === true;
  if (!inPlace) {
    try {
      const [liveStat, parentStat] = await Promise.all([
        stat(live), stat(dirname(live)),
      ]);
      inPlace = liveStat.dev !== parentStat.dev;
    } catch {
      inPlace = false; // missing live folder: plain rename swap creates it
    }
  }
  return inPlace
    ? {
        fresh: join(live, `.ha-new-${prefix}`),
        preserved: join(live, `.ha-pre-${prefix}`),
        inPlace,
      }
    : {
        fresh: `${live}.ha-new-${prefix}`,
        preserved: `${live}.pre-ha-${prefix}`,
        inPlace,
      };
}

async function exists(path: string): Promise<boolean> {
  return lstat(path).then(() => true, () => false);
}

/** First free kept-aside path, so a retry never overwrites an older tree. */
async function freePreservedPath(preserved: string): Promise<string> {
  if (!await exists(preserved)) return preserved;
  for (let index = 2; index < 100; index++) {
    const candidate = `${preserved}-${index}`;
    if (!await exists(candidate)) return candidate;
  }
  throw new Error("Too many kept-aside copies of this folder");
}

/**
 * Swap the materialized `fresh` tree into `live`. The old tree is kept at
 * the returned path. `fresh` must already hold the verified new tree.
 */
export async function publishMaterializedDataset(options: {
  live: string;
  paths: DatasetPublishPaths;
}): Promise<{ preserved: string }> {
  const { live, paths } = options;
  const preserved = await freePreservedPath(paths.preserved);
  if (!paths.inPlace) {
    let movedAside = false;
    try {
      await rename(live, preserved).then(() => { movedAside = true; },
        (error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; });
      await rename(paths.fresh, live);
      // Node-local session secret never travels: restore this computer's
      // own from the kept-aside tree, replacing any copy that arrived.
      if (movedAside && await exists(join(preserved, ".session-secret"))) {
        await rm(join(live, ".session-secret"), { force: true });
        await rename(join(preserved, ".session-secret"), join(live, ".session-secret"));
      }
    } catch (error) {
      if (movedAside) await rename(preserved, live).catch(() => undefined);
      throw error;
    }
    return { preserved };
  }
  // In place (mounted folder): move old entries aside, then new entries up.
  // Reserved entries from this or an earlier attempt stay where they are.
  await mkdir(preserved, { recursive: true, mode: 0o700 });
  const freshName = basename(paths.fresh);
  const preservedName = basename(preserved);
  for (const entry of await readdir(live)) {
    if (entry === freshName || entry === preservedName ||
        entry === ".session-secret" ||
        HA_RESERVED_ROOT_ENTRY.test(entry)) continue;
    await rename(join(live, entry), join(preserved, entry));
  }
  for (const entry of await readdir(paths.fresh)) {
    if (entry === ".session-secret") continue; // node-local, see above
    await rename(join(paths.fresh, entry), join(live, entry));
  }
  await rm(paths.fresh, { recursive: true, force: true });
  return { preserved };
}

/** Remove a leftover new-tree folder from a failed attempt, so the retry
 * materializes into an empty folder. Only the exact computed path. */
export async function clearFreshDatasetTree(fresh: string): Promise<void> {
  await rm(fresh, { recursive: true, force: true });
}
