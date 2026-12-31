import "server-only";

import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { inspectManagedRoot, openManagedDirectory } from "./storage-measure";
import { ClusterStateError } from "./state";

const checkpointIdSchema = z.uuid().refine(id => id === id.toLowerCase());

function sameRoot(a: Awaited<ReturnType<typeof inspectManagedRoot>>, b: typeof a) {
  return a.mountId === b.mountId && a.filesystemId === b.filesystemId &&
    a.inode === b.inode && a.filesystemPath === b.filesystemPath;
}

/** Locally approved staging root is a private parent, never the dataset
 * itself. Allocate each checkpoint exclusively under a descriptor-anchored
 * parent. Failed/previous checkpoints are retained, not overwritten. */
export async function createCheckpointStaging(root: string, checkpointId: string) {
  const id = checkpointIdSchema.parse(checkpointId);
  const expected = await inspectManagedRoot(root);
  const parent = await openManagedDirectory(root);
  try {
    const stat = await parent.stat({ bigint: true });
    if (stat.ino.toString() !== expected.inode || (stat.mode & 0o077n) ||
        (process.getuid && stat.uid !== BigInt(process.getuid())) ||
        !sameRoot(expected, await inspectManagedRoot(root))) throw new ClusterStateError("unsafe-path");
    const childPath = join(root, id);
    try { await mkdir(`/proc/self/fd/${parent.fd}/${id}`, { mode: 0o700 }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new ClusterStateError("conflict", "checkpoint-staging-exists");
      throw error;
    }
    await parent.sync();
    const child = await inspectManagedRoot(childPath);
    if (!sameRoot(expected, await inspectManagedRoot(root)) ||
        child.mountId !== expected.mountId || child.filesystemId !== expected.filesystemId ||
        child.filesystemPath !== join(expected.filesystemPath, id)) throw new ClusterStateError("unsafe-path");
    return child;
  } finally { await parent.close(); }
}
