import "server-only";

import { Readable } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import type busboy from "busboy";
import { type FileInfo } from "busboy";

/**
 * Reads a multipart body, handing each file to `onFile` as it arrives.
 *
 * A client that goes away mid-upload makes the body fail. With nothing
 * listening for that, it was an uncaught exception: one phone losing its Wi-Fi
 * stopped the whole server. Here it ends the files being written and rejects.
 */
export function receiveMultipart<T>(input: {
  body: ReadableStream | null;
  parser: ReturnType<typeof busboy>;
  onFile: (stream: Readable, info: FileInfo) => Promise<T>;
}): Promise<T[]> {
  const { body, parser, onFile } = input;
  if (!body) return Promise.reject(new Error("No request body"));

  return new Promise((resolve, reject) => {
    const source = Readable.fromWeb(body as WebReadableStream);
    const files: Promise<T>[] = [];
    let failed = false;

    const fail = (error: unknown) => {
      if (failed) return;
      failed = true;
      // The rest of the body is read and dropped, so the answer still gets out.
      source.unpipe(parser);
      source.resume();
      parser.destroy(error as Error);
      void Promise.allSettled(files).then(() => reject(error));
    };

    parser.on("file", (_field, stream, info) => {
      // Ended below when anything fails; if onFile has let go of it by then, nobody else is listening.
      stream.on("error", () => undefined);
      const file = onFile(stream, info);
      files.push(file);
      file.catch(fail);
    });
    parser.on("finish", () => void Promise.all(files).then(resolve, fail));
    parser.on("error", fail);
    source.on("error", fail);
    source.pipe(parser);
  });
}
