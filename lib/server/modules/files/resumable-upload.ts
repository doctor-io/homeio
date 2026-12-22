import "server-only";

import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, open, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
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
    partial: path.join(path.dirname(target.absolutePath), `.homeio-upload-${id}`),
    note: path.join(notesDir(), id),
  };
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
  try {
    const place = await locate(upload);
    if (!place) return { received: 0, result: "skipped" };
    const { target, partial, note } = place;

    const before = await infoOf(partial);
    // A gap would leave zeros in the file: say where to go on from instead.
    if (offset > (before?.size ?? 0)) return { received: before?.size ?? 0 };
    if (!before) {
      await mkdir(notesDir(), { recursive: true });
      await writeFile(note, partial);
      await (await open(partial, "a")).close();
    }

    // At its own place rather than appended: a cut request that is still being
    // read when its replacement arrives writes the same bytes twice, no harm done.
    if (body) {
      await pipeline(
        Readable.fromWeb(body as WebReadableStream),
        createWriteStream(partial, { flags: "r+", start: offset, flush: true }),
      );
    }

    const received = (await stat(partial)).size;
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
    throw mapFsError(error, "Failed to upload files");
  }
}

export async function cancelResumableUpload(upload: ResumableUpload) {
  const place = await locate(upload);
  if (!place) return;
  await rm(place.partial, { force: true });
  await rm(place.note, { force: true });
}
