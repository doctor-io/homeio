import "server-only";

import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, open, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { readDiskRoom } from "@/lib/server/modules/files/disk-room";
import { FileServiceError, mapFsError, publishUpload, resolveUploadTarget } from "@/lib/server/modules/files/service";
import { resolveStoreStacksRoot } from "@/lib/server/storage/data-root";
import type { ResumableUploadState } from "@/lib/shared/contracts/files";

/**
 * A big file sent in pieces. What has arrived waits beside its destination,
 * under a hidden name made from the file's own details: after a cut, a reload
 * or a restart, sending the same file again finds it and goes on from there.
 */
export type ResumableUpload = {
  userId: string;
  destinationPath: string;
  name: string;
  size: number;
  modified: number;
  includeHidden: boolean;
};

// The data disk also runs the database and the apps: a big file never takes its last bytes.
const DATA_DISK_KEEPS_BYTES = 1024 ** 3;
const KEEP_UNFINISHED_MS = 7 * 24 * 60 * 60 * 1000;

/** One note per unfinished upload, naming its hidden file, so forgotten ones can be found on any disk. */
const notesDir = () => path.join(resolveStoreStacksRoot(), ".uploads");

const infoOf = (file: string) =>
  stat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });

async function locate(upload: ResumableUpload) {
  const target = await resolveUploadTarget(upload.destinationPath, upload.name, upload.includeHidden);
  if (!target) return null;
  const id = createHash("sha256")
    .update(JSON.stringify([upload.userId, target.relativePath, upload.size, upload.modified]))
    .digest("hex")
    .slice(0, 32);
  return {
    target: target.absolutePath,
    rootPath: target.rootPath,
    partial: path.join(path.dirname(target.absolutePath), `.homeio-upload-${id}`),
    note: path.join(notesDir(), id),
  };
}

/** A file that cannot fit is refused before it fills the disk: what is running there needs the rest. */
async function assertRoomFor(bytes: number, folder: string, rootPath: string) {
  const room = await readDiskRoom(folder, rootPath);
  if (!room || room.freeBytes === null) return;
  if (room.freeBytes - (room.onDataDisk ? DATA_DISK_KEEPS_BYTES : 0) < bytes) {
    throw Object.assign(new Error("Not enough room for the whole file"), { code: "ENOSPC" });
  }
}

async function removeForgotten() {
  const before = Date.now() - KEEP_UNFINISHED_MS;
  for (const id of await readdir(notesDir()).catch(() => [])) {
    const note = path.join(notesDir(), id);
    if (((await infoOf(note))?.mtimeMs ?? Infinity) > before) continue;
    const partial = await readFile(note, "utf8");
    if (((await infoOf(partial))?.mtimeMs ?? 0) > before) continue;
    await rm(partial, { force: true });
    await rm(note, { force: true });
  }
}

/** How much of the file is already here. */
export async function resumableUploadState(upload: ResumableUpload): Promise<ResumableUploadState> {
  await removeForgotten().catch(() => undefined);
  try {
    const place = await locate(upload);
    if (!place) return { received: 0, result: "skipped" };
    return { received: (await infoOf(place.partial))?.size ?? 0 };
  } catch (error) {
    throw mapFsError(error, "Failed to upload files");
  }
}

export async function receiveUploadPiece(
  upload: ResumableUpload,
  offset: number,
  body: ReadableStream | null,
): Promise<ResumableUploadState> {
  let place: Awaited<ReturnType<typeof locate>> = null;
  try {
    place = await locate(upload);
    if (!place) return { received: 0, result: "skipped" };
    const { target, partial, note, rootPath } = place;

    const before = await infoOf(partial);
    // A gap would leave zeros in the file: say where to go on from instead.
    if (offset > (before?.size ?? 0)) return { received: before?.size ?? 0 };
    await assertRoomFor(upload.size - (before?.size ?? 0), path.dirname(target), rootPath);
    if (!before) {
      await mkdir(notesDir(), { recursive: true });
      await writeFile(note, partial);
      await (await open(/* turbopackIgnore: true */ partial, "a")).close();
    }

    // At its own place rather than appended: a cut request that is still being
    // read when its replacement arrives writes the same bytes twice, no harm done.
    if (body) {
      await pipeline(
        Readable.fromWeb(body as WebReadableStream),
        createWriteStream(partial, { flags: "r+", start: offset, flush: true }),
      );
    }

    const received = (await stat(/* turbopackIgnore: true */ partial)).size;
    if (received < upload.size) return { received };

    let result: ResumableUploadState["result"] = "uploaded";
    if (received > upload.size) {
      await rm(partial, { force: true });
      await rm(note, { force: true });
      throw new FileServiceError("The file changed while it was being sent. Send it again.", { code: "invalid_path", statusCode: 400 });
    }
    await publishUpload(partial, target).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
      result = "skipped";
    });
    await rm(partial, { force: true });
    await rm(note, { force: true });
    return { received, result };
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    // Hidden, it would keep the disk full for a week with nothing to show for it.
    if (place && code === "ENOSPC") {
      await rm(place.partial, { force: true }).catch(() => undefined);
      await rm(place.note, { force: true }).catch(() => undefined);
    }
    // Another tab sent the same file and finished first.
    if (place && code === "ENOENT" && (await infoOf(place.target).catch(() => null))) return { received: upload.size, result: "skipped" };
    throw mapFsError(error, "Failed to upload files");
  }
}

export async function cancelResumableUpload(upload: ResumableUpload) {
  const place = await locate(upload);
  if (!place) return;
  await rm(place.partial, { force: true });
  await rm(place.note, { force: true });
}
