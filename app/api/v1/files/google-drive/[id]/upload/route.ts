import "server-only";

import { type NextRequest, NextResponse } from "next/server";
import { Readable } from "node:stream";
import busboy from "busboy";
import { receiveMultipart } from "@/lib/server/http/receive-multipart";
import { uploadToDrive } from "@/lib/server/modules/files/google-drive-api";
import { GoogleDriveError } from "@/lib/server/modules/files/google-drive";
import { createRequestId, logServerAction } from "@/lib/server/logging/logger";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import type { DriveUploadResponse } from "@/lib/shared/contracts/google-drive";

export const runtime = "nodejs";
export const maxDuration = 300;

async function streamingDriveUpload(
  req: NextRequest,
  connectionId: string,
): Promise<DriveUploadResponse> {
  let parser: ReturnType<typeof busboy>;
  try {
    parser = busboy({ headers: { "content-type": req.headers.get("content-type") ?? "" } });
  } catch (err) {
    throw new Error(`Invalid multipart request: ${String(err)}`);
  }

  let folderId = "root";
  parser.on("field", (name, value) => {
    if (name === "folderId") folderId = value;
  });

  const uploaded = await receiveMultipart({
    body: req.body,
    parser,
    onFile: (fileStream, info) =>
      uploadToDrive(
        connectionId,
        folderId,
        info.filename,
        info.mimeType || "application/octet-stream",
        Readable.toWeb(fileStream) as ReadableStream,
      ),
  });
  return { uploaded };
}

type Context = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, context: Context) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();
  const { id } = await context.params;

  try {
    const data = await streamingDriveUpload(request, id);

    if (data.uploaded.length === 0) {
      return NextResponse.json({ error: "No files provided", code: "no_files" }, { status: 400 });
    }

    return NextResponse.json({ data });
  } catch (error) {
    if (error instanceof GoogleDriveError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.statusCode });
    }
    logServerAction({
      level: "error",
      layer: "api",
      action: "files.google-drive.upload.post",
      status: "error",
      requestId,
      message: "Drive upload failed",
      error,
      meta: { id },
    });
    return NextResponse.json({ error: "Upload failed", code: "internal_error" }, { status: 500 });
  }
}
