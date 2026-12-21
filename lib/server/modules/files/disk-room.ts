import "server-only";

import { stat, statfs } from "node:fs/promises";
import type { FolderDisk } from "@/lib/shared/contracts/files";

/**
 * The room on the disk a folder is really on: a drive mounted at /DATA/sdc1 has
 * its own, whatever the data disk has left. Undefined when it can't be read, so
 * a listing never fails over it.
 */
export async function readDiskRoom(folder: string, dataRoot: string): Promise<FolderDisk | undefined> {
  try {
    const [space, folderInfo, rootInfo] = await Promise.all([statfs(folder), stat(folder), stat(dataRoot)]);
    return {
      // Some network and FUSE mounts report no blocks at all: unknown, not full.
      freeBytes: space.blocks > 0 ? space.bavail * space.bsize : null,
      onDataDisk: folderInfo.dev === rootInfo.dev,
    };
  } catch {
    return undefined;
  }
}
