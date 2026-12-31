import "server-only";

import { constants } from "node:fs";
import { copyFile, mkdir, readdir, stat } from "node:fs/promises";
import path from "node:path";

import { resolvePathWithinFilesRoot } from "@/lib/server/modules/files/path-resolver";
import type { PhotoImportStatus } from "@/lib/shared/contracts/usb";

/**
 * "Import photos" on a USB drive: every photo and video on it that is not in
 * Pictures yet, copied into Pictures/<year it was taken>. "Not there yet"
 * means no file of the same name and size in that year's folder, so running
 * it again after a new trip only copies the new ones.
 */

const MEDIA = /\.(jpe?g|heic|heif|png|webp|gif|dng|raw|cr2|cr3|nef|arw|orf|rw2|raf|mp4|mov|m4v|3gp|avi|mts)$/i;
// ponytail: walks at most 50k files; a card bigger than that imports in several runs.
const MAX_FILES = 50_000;

type Found = { source: string; name: string; size: number; year: number };

async function walk(dir: string, out: Found[]) {
  if (out.length >= MAX_FILES) return;
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (out.length >= MAX_FILES) return;
    // Hidden folders and the trash a camera or a Mac leaves behind are not photos.
    if (entry.name.startsWith(".") || entry.name === "System Volume Information") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await walk(full, out);
    else if (entry.isFile() && MEDIA.test(entry.name)) {
      const info = await stat(full).catch(() => null);
      if (info) out.push({ source: full, name: entry.name, size: info.size, year: info.mtime.getFullYear() });
    }
  }
}

async function newOnes(drivePath: string) {
  const drive = await resolvePathWithinFilesRoot({ inputPath: drivePath, requiredPrefix: "Removable" });
  const pictures = await resolvePathWithinFilesRoot({ inputPath: "Pictures", allowMissingLeaf: true });
  const found: Found[] = [];
  // A camera keeps them in DCIM; anything else, look through the whole drive.
  const dcim = path.join(drive.absolutePath, "DCIM");
  await walk((await stat(dcim).catch(() => null))?.isDirectory() ? dcim : drive.absolutePath, found);

  // Each year's folder read once: name → sizes, so "IMG_3 (2).JPG" from an
  // earlier "keep both" still counts as already imported.
  const folders = new Map<string, Map<string, number[]>>();
  async function sizesIn(folder: string) {
    let sizes = folders.get(folder);
    if (!sizes) {
      sizes = new Map();
      for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
        if (!entry.isFile()) continue;
        const info = await stat(path.join(folder, entry.name)).catch(() => null);
        if (!info) continue;
        const key = entry.name.replace(/ \(\d+\)(?=\.[^.]*$|$)/, "").toLowerCase();
        sizes.set(key, [...(sizes.get(key) ?? []), info.size]);
      }
      folders.set(folder, sizes);
    }
    return sizes;
  }

  const fresh: Array<Found & { target: string }> = [];
  for (const file of found) {
    const folder = path.join(pictures.absolutePath, String(file.year));
    if ((await sizesIn(folder)).get(file.name.toLowerCase())?.includes(file.size)) continue;
    fresh.push({ ...file, target: path.join(folder, file.name) });
  }
  return fresh;
}

function targetLabel(years: number[]) {
  const unique = [...new Set(years)].sort();
  return unique.length === 1 ? `Pictures/${unique[0]}` : "Pictures";
}

type Job = PhotoImportStatus & { drivePath: string };
const jobs = new Map<string, Job>();

export async function getPhotoImportStatus(drivePath: string): Promise<PhotoImportStatus> {
  const job = jobs.get(drivePath);
  if (job?.state === "running") return job;
  const fresh = await newOnes(drivePath);
  return {
    state: job?.state === "done" || job?.state === "failed" ? job.state : "idle",
    found: fresh.length,
    bytes: fresh.reduce((sum, file) => sum + file.size, 0),
    target: targetLabel(fresh.map((file) => file.year)),
    copied: job?.copied ?? 0,
    error: job?.error ?? null,
  };
}

/** Starts the copy in the background; the status call reports how far it got. */
export async function startPhotoImport(drivePath: string): Promise<PhotoImportStatus> {
  const running = jobs.get(drivePath);
  if (running?.state === "running") return running;
  const fresh = await newOnes(drivePath);
  const job: Job = {
    drivePath,
    state: "running",
    found: fresh.length,
    bytes: fresh.reduce((sum, file) => sum + file.size, 0),
    target: targetLabel(fresh.map((file) => file.year)),
    copied: 0,
    error: null,
  };
  jobs.set(drivePath, job);

  void (async () => {
    try {
      for (const file of fresh) {
        await mkdir(path.dirname(file.target), { recursive: true });
        let target = file.target;
        // Same name, different photo: keep both, as Files does.
        for (let n = 2; await stat(/* turbopackIgnore: true */ target).then(() => true, () => false); n += 1) {
          const ext = path.extname(file.target);
          target = `${file.target.slice(0, -ext.length || undefined)} (${n})${ext}`;
        }
        await copyFile(file.source, target, constants.COPYFILE_EXCL);
        job.copied += 1;
      }
      job.state = "done";
    } catch (error) {
      job.state = "failed";
      job.error = error instanceof Error ? error.message : "The import stopped.";
    }
  })();
  return job;
}
