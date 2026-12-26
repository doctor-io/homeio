import "server-only";

import { lstat, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { logServerAction } from "@/lib/server/logging/logger";
import { pruneDockerImages } from "@/lib/server/modules/docker/maintenance-service";
import { DRIVE_TRASH_FOLDER } from "@/lib/server/modules/files/drive-trash";
import { resolvePathWithinFilesRoot } from "@/lib/server/modules/files/path-resolver";
import { emptyTrash, getTrashSummary } from "@/lib/server/modules/files/trash-service";
import * as dockerPlatform from "@/lib/server/platform/docker";
import type { CleanupRequest, CleanupResult, CleanupSummary } from "@/lib/shared/contracts/files";

// "Free up space": what can go without touching anyone's files, and the
// biggest files, which only their owner can decide about.

const OLD_AFTER_MS = 30 * 24 * 60 * 60 * 1000;
/** Past this many entries a walk stops; the numbers are then a floor, not a total. */
const MAX_ENTRIES = 20_000;
const BIGGEST_COUNT = 3;
/** Top-level folders that are not the user's files: app data, and Homeio's own. */
const NOT_USER_FILES = new Set(["AppData", "Apps", "lost+found"]);

type Found = { relativePath: string; absolutePath: string; bytes: number; modifiedAt: number };

/** Every regular file under `root`, depth first, without following links. */
async function walk(root: string, rootRelative: string, skipTop?: (name: string) => boolean) {
  const files: Found[] = [];
  const pending: { abs: string; rel: string; top: boolean }[] = [{ abs: root, rel: rootRelative, top: true }];
  let visited = 0;
  while (pending.length > 0 && visited < MAX_ENTRIES) {
    const current = pending.pop()!;
    const names = await readdir(current.abs).catch(() => [] as string[]);
    for (const name of names) {
      if (current.top && skipTop?.(name)) continue;
      if (name === DRIVE_TRASH_FOLDER) continue;
      visited += 1;
      const abs = path.join(current.abs, name);
      const rel = current.rel ? `${current.rel}/${name}` : name;
      const info = await lstat(abs).catch(() => null);
      if (!info || info.isSymbolicLink()) continue;
      if (info.isDirectory()) pending.push({ abs, rel, top: false });
      else if (info.isFile()) files.push({ relativePath: rel, absolutePath: abs, bytes: info.size, modifiedAt: info.mtimeMs });
    }
  }
  return { files, complete: pending.length === 0 };
}

async function oldDownloads(now: number) {
  const downloads = await resolvePathWithinFilesRoot({ inputPath: "Download", allowMissingLeaf: true });
  if (!downloads.exists) return [];
  const { files } = await walk(downloads.absolutePath, downloads.relativePath);
  return files.filter((file) => now - file.modifiedAt > OLD_AFTER_MS);
}

/** "22.3GB (45%)" from `docker system df`, in bytes. */
export function parseDockerSize(value: string): number {
  const match = /^([\d.]+)\s*([kKMGT]?B)/.exec(value.trim());
  if (!match) return 0;
  const power = { B: 0, kB: 1, KB: 1, MB: 2, GB: 3, TB: 4 }[match[2]] ?? 0;
  return Math.round(Number(match[1]) * 1000 ** power);
}

async function reclaimableImageBytes() {
  try {
    const { stdout } = await dockerPlatform.docker(["system", "df", "--format", "{{json .}}"]);
    for (const line of stdout.split("\n")) {
      if (!line.trim()) continue;
      const row = JSON.parse(line) as { Type?: string; Reclaimable?: string };
      if (row.Type === "Images") return parseDockerSize(row.Reclaimable ?? "");
    }
  } catch {
    // No Docker, or no permission: there is simply nothing to offer here.
  }
  return null;
}

export async function getCleanupSummary(): Promise<CleanupSummary> {
  const now = Date.now();
  const root = await resolvePathWithinFilesRoot({ allowEmpty: true });
  const [trash, downloads, images, everything] = await Promise.all([
    getTrashSummary().catch(() => ({ itemCount: 0, totalBytes: 0 })),
    oldDownloads(now),
    reclaimableImageBytes(),
    walk(root.absolutePath, "", (name) => name.startsWith(".") || NOT_USER_FILES.has(name)),
  ]);
  const biggest = [...everything.files]
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, BIGGEST_COUNT)
    .map((file) => ({ path: file.relativePath, bytes: file.bytes }));

  return {
    trash: { count: trash.itemCount, bytes: trash.totalBytes },
    oldDownloads: { count: downloads.length, bytes: downloads.reduce((sum, file) => sum + file.bytes, 0) },
    unusedImages: images === null ? null : { bytes: images },
    biggest,
  };
}

export async function runCleanup(request: CleanupRequest): Promise<CleanupResult> {
  const done: CleanupResult["done"] = [];
  if (request.trash) {
    await emptyTrash();
    done.push("trash");
  }
  if (request.oldDownloads) {
    // Measured again now, so only files still old at this moment go.
    for (const file of await oldDownloads(Date.now())) {
      await rm(file.absolutePath, { force: true });
    }
    done.push("oldDownloads");
  }
  if (request.unusedImages) {
    await pruneDockerImages();
    done.push("unusedImages");
  }
  logServerAction({
    layer: "service",
    action: "files.cleanup",
    status: "success",
    message: "Freed up space",
    meta: { done },
  });
  return { done };
}
