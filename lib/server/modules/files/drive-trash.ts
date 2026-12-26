import "server-only";

import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import * as storage from "@/lib/server/platform/storage";
import { resolveStoreAppDataRoot, resolveStoreStacksRoot } from "@/lib/server/storage/data-root";
import { DRIVE_TRASH_PREFIX } from "@/lib/shared/drive-trash";

/**
 * Each drive mounted inside the files root keeps what is deleted from it in a
 * hidden folder of its own. In the one Trash, on the system disk, deleting was
 * a copy: a film from a 4 TB drive needed its size free on the SSD.
 *
 * The Trash shows them all together: "Trash/drive:HDD/film.mkv" is
 * HDD/.homeio-trash/film.mkv.
 */
export const DRIVE_TRASH_FOLDER = ".homeio-trash";

/** Homeio's own folders. A share is another view of a folder that has its own trash. */
const NOT_DRIVES = new Set([".Trash", ".Shared", ".Network"]);

type Mount = { device: string; root: string; point: string; type: string; source: string };

export type TrashDrive = {
  /** The part after "Trash/": "drive:Removable:Samsung". */
  key: string;
  /** The mount folder in the files root: "Removable/Samsung". */
  relativePath: string;
  absolutePath: string;
};

function parseMountInfo(text: string): Mount[] {
  // The kernel writes a space in a path as \040.
  const unescape = (value: string) => value.replace(/\\([0-7]{3})/g, (_, code: string) => String.fromCharCode(parseInt(code, 8)));
  return text.split("\n").flatMap((line) => {
    const [mount, about] = line.split(" - ");
    const [, , device, root, point] = (mount ?? "").split(" ");
    const [type, source] = (about ?? "").split(" ");
    if (!device || !root || !point || !type || !source) return [];
    return [{ device, root: unescape(root), point: unescape(point), type, source: unescape(source) }];
  });
}

/** Only disks of this server: looking at a network share that stopped answering would hang the Trash. */
function isLocalDisk({ type, source }: Mount) {
  return source.startsWith("/dev/") || type === "zfs" || type === "fuse.mergerfs";
}

const holds = (folder: string, inside: string) => inside === folder || inside.startsWith(`${folder}/`);

export async function listTrashDrives(filesRoot: string): Promise<TrashDrive[]> {
  const root = await realpath(filesRoot).catch(() => filesRoot);
  const mounts = parseMountInfo(await storage.readMountInfo());
  const drives = new Map<string, TrashDrive>();
  for (const mount of mounts) {
    if (!mount.point.startsWith(`${root}/`) || !isLocalDisk(mount)) continue;
    const relativePath = mount.point.slice(root.length + 1);
    // ":" stands for "/" in the key.
    if (NOT_DRIVES.has(relativePath.split("/")[0]!) || relativePath.includes(":")) continue;
    // Homeio's own storage on a disk of its own: backups copy it, so its deleted files stay out of it.
    if ([resolveStoreAppDataRoot(), resolveStoreStacksRoot()].some((own) => holds(mount.point, own))) continue;
    drives.set(relativePath, {
      key: `${DRIVE_TRASH_PREFIX}${relativePath.replaceAll("/", ":")}`,
      relativePath,
      absolutePath: mount.point,
    });
  }
  return [...drives.values()];
}

/** The drive a file is on, the innermost one. Not for the folder the drive is mounted on. */
export function driveOf(drives: TrashDrive[], absolutePath: string): TrashDrive | undefined {
  return drives
    .filter((drive) => absolutePath.startsWith(`${drive.absolutePath}/`))
    .sort((a, b) => b.absolutePath.length - a.absolutePath.length)[0];
}

/**
 * Fails with EBUSY when a drive or a network share is mounted in that folder.
 * Linux refuses to rename the mount folder itself, but moves a folder above it
 * together with the drive, and deleting that would empty the drive.
 */
export async function assertNothingMountedIn(folder: string) {
  const mounts = parseMountInfo(await storage.readMountInfo());
  if (mounts.some((mount) => holds(folder, mount.point))) {
    throw Object.assign(new Error("Something is mounted in this folder"), { code: "EBUSY" });
  }
}

async function isSameFile(a: string, b: string) {
  const [one, other] = await Promise.all([lstat(a), lstat(b)]).catch(() => []);
  return Boolean(one && other && one.dev === other.dev && one.ino === other.ino);
}

/**
 * A shared folder is mounted a second time in .Shared, and Linux copies
 * between two mounts even on one disk. This is the same file by its first
 * path, or the path as given when there is none.
 */
export async function behindShare(filesRoot: string, absolutePath: string, isSame = isSameFile): Promise<string> {
  const root = await realpath(filesRoot).catch(() => filesRoot);
  const shared = path.join(root, ".Shared");
  if (!absolutePath.startsWith(`${shared}/`)) return absolutePath;

  const mounts = parseMountInfo(await storage.readMountInfo());
  const share = mounts
    .filter((mount) => holds(shared, mount.point) && holds(mount.point, absolutePath))
    .sort((a, b) => b.point.length - a.point.length)[0];
  if (!share) return absolutePath;

  const onDisk = path.posix.join(share.root, absolutePath.slice(share.point.length));
  for (const mount of mounts) {
    if (mount.device !== share.device || holds(shared, mount.point)) continue;
    const below = path.posix.relative(mount.root, onDisk);
    if (below.startsWith("..")) continue;
    const candidate = path.posix.join(mount.point, below);
    if (candidate.startsWith(`${root}/`) && (await isSame(candidate, absolutePath))) return candidate;
  }
  return absolutePath;
}
