import { open, type FileHandle } from "node:fs/promises";

const CHUNK = 64 * 1024;

/**
 * A file as a web stream, for a response body. Not Readable.toWeb: when a
 * client drops the request (a video player does on every seek), Node 22 can
 * still push into the closed controller and throw outside any handler, which
 * takes the whole server down. Here a read after cancel only fails its pull.
 * `end` is inclusive, like an HTTP range.
 */
export function fileStream(filePath: string, range?: { start: number; end: number }): ReadableStream<Uint8Array> {
  let handle: FileHandle | undefined;
  let position = range?.start ?? 0;
  const stop = range ? range.end + 1 : Number.POSITIVE_INFINITY;
  const close = async () => {
    const opened = handle;
    handle = undefined;
    await opened?.close().catch(() => {});
  };

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        handle ??= await open(filePath, "r");
        const length = Math.min(CHUNK, stop - position);
        const { bytesRead, buffer } = length > 0 ? await handle.read(new Uint8Array(length), 0, length, position) : { bytesRead: 0, buffer: new Uint8Array() };
        if (bytesRead === 0) {
          await close();
          controller.close();
          return;
        }
        position += bytesRead;
        controller.enqueue(buffer.subarray(0, bytesRead));
      } catch (error) {
        await close();
        throw error;
      }
    },
    cancel: close,
  });
}

/** A Range header against a file's size: null when there is none to follow, so the whole file goes. */
export function byteRange(header: string | null, size: number) {
  const match = header?.match(/^bytes=(\d*)-(\d*)$/);
  if (!match || (match[1] === "" && match[2] === "")) return null;
  const start = match[1] === "" ? Math.max(0, size - Number(match[2])) : Number(match[1]);
  const end = match[1] === "" || match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1);
  return start <= end && start < size ? { start, end } : "unsatisfiable";
}
