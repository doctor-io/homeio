import "server-only";

import { type NextRequest, NextResponse } from "next/server";
import { Readable } from "node:stream";
import busboy from "busboy";
import { receiveMultipart } from "@/lib/server/http/receive-multipart";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import {
  createRequestId,
  logServerAction,
  withServerTiming,
} from "@/lib/server/logging/logger";
import {
  FileServiceError,
  uploadFiles,
} from "@/lib/server/modules/files/service";
import type { FileUploadResponse } from "@/lib/shared/contracts/files";

export const runtime = "nodejs";

export const maxDuration = 300;

/**
 * Stream-parse a multipart upload and pipe each file directly to disk via
 * uploadFiles, so the full file body is never held in memory at once.
 *
 * Fields (path, includeHidden) MUST appear before file parts in the
 * multipart body — this is the convention and what the client sends.
 */
async function streamingUpload(req: NextRequest): Promise<FileUploadResponse> {
  let parser: ReturnType<typeof busboy>;
  try {
    // preservePath: a folder upload names each file by its path inside the folder; uploadFiles checks every segment.
    // defParamCharset: browsers send file names as raw UTF-8; busboy's latin1 default turned "é" into "Ã©".
    parser = busboy({ headers: { "content-type": req.headers.get("content-type") ?? "" }, preservePath: true, defParamCharset: "utf8" });
  } catch (err) {
    throw new Error(`Invalid multipart request: ${String(err)}`);
  }

  let destinationPath = "";
  let includeHidden = false;
  parser.on("field", (name, value) => {
    if (name === "path") destinationPath = value;
    if (name === "includeHidden") includeHidden = value === "true";
  });

  const results = await receiveMultipart({
    body: req.body,
    parser,
    onFile: (fileStream, info) => {
      // Wrap the live busboy Node.js Readable as a web ReadableStream so it
      // matches the uploadFiles interface. uploadFiles calls stream() and
      // immediately pipes the result — data flows directly to disk without
      // any intermediate in-memory buffer.
      let byteCount = 0;
      fileStream.on("data", (chunk: Buffer) => {
        byteCount += chunk.length;
      });
      const webStream = Readable.toWeb(fileStream) as ReadableStream;

      // The client sends the fields first, so these are already set.
      return uploadFiles({
        destinationPath,
        includeHidden,
        files: [
          {
            name: info.filename,
            get size() {
              return byteCount;
            },
            stream: () => webStream,
          },
        ],
      });
    },
  });

  return {
    uploaded: results.flatMap((result) => result.uploaded),
    skipped: results.flatMap((result) => result.skipped),
  };
}

export async function POST(request: NextRequest) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();

  try {
    return await withServerTiming(
      {
        layer: "api",
        action: "files.upload.post",
        requestId,
      },
      async () => {
        const data = await streamingUpload(request);

        if (data.uploaded.length === 0 && data.skipped.length === 0) {
          return NextResponse.json(
            { error: "No files provided" },
            { status: 400 },
          );
        }

        return NextResponse.json({ data });
      },
    );
  } catch (error) {
    if (error instanceof FileServiceError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.statusCode },
      );
    }

    logServerAction({
      layer: "api",
      action: "files.upload.post",
      requestId,
      error: error instanceof Error ? error : new Error(String(error)),
    });

    return NextResponse.json(
      { error: "Failed to upload files" },
      { status: 500 },
    );
  }
}
