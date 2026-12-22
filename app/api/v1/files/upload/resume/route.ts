import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { createRequestId, logServerAction } from "@/lib/server/logging/logger";
import {
  cancelResumableUpload,
  receiveUploadPiece,
  resumableUploadState,
  type ResumableUpload,
} from "@/lib/server/modules/files/resumable-upload";
import { FileServiceError } from "@/lib/server/modules/files/service";

export const runtime = "nodejs";

const whole = z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const query = z.object({
  path: z.string().default(""),
  name: z.string().min(1),
  size: whole,
  modified: whole,
  offset: whole.default(0),
  includeHidden: z.string().optional(),
});

/** Shared by the three methods: who is asking, about which file, and how a failure is answered. */
function handler(run: (upload: ResumableUpload, offset: number, request: Request) => Promise<unknown>) {
  return async (request: Request) => {
    const apiSession = await requireApiSession(request);
    if (apiSession.response) return apiSession.response;
    const parsed = query.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!parsed.success) return NextResponse.json({ error: "Invalid upload" }, { status: 400 });

    const { path: destinationPath, offset, includeHidden, ...file } = parsed.data;
    try {
      const data = await run(
        { ...file, destinationPath, includeHidden: includeHidden === "true", userId: apiSession.session.userId },
        offset,
        request,
      );
      return NextResponse.json({ data: data ?? null });
    } catch (error) {
      logServerAction({
        layer: "api",
        action: "files.upload.resume",
        requestId: createRequestId(),
        error: error instanceof Error ? error : new Error(String(error)),
      });
      if (error instanceof FileServiceError) {
        return NextResponse.json({ error: error.message, code: error.code }, { status: error.statusCode });
      }
      return NextResponse.json({ error: "Failed to upload files" }, { status: 500 });
    }
  };
}

export const GET = handler((upload) => resumableUploadState(upload));
export const POST = handler((upload, offset, request) => receiveUploadPiece(upload, offset, request.body));
export const DELETE = handler((upload) => cancelResumableUpload(upload));
