import { createReadStream } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { type NextRequest, NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import { serverEnv } from "@/lib/server/env";
import {
  FileServiceError,
  getMimeTypeForExtension,
  resolveReadableFileAbsolutePath,
} from "@/lib/server/modules/files/service";

export const runtime = "nodejs";

function toAttachmentFilename(filePath: string) {
  const fileName = path.basename(filePath).replaceAll('"', "");
  return `attachment; filename="${fileName}"`;
}

export async function GET(request: NextRequest) {
  return handleApiAction(
    request,
    {
      action: "files.download.get",
      failure: "Unable to download file",
      failureCode: "internal_error",
      knownErrors: [FileServiceError],
    },
    async () => {
      const filePath = request.nextUrl.searchParams.get("path");
      if (!filePath) {
        return NextResponse.json(
          {
            error: "Missing file path",
            code: "invalid_path",
          },
          {
            status: 400,
          },
        );
      }

      const includeHidden =
        serverEnv.FILES_ALLOW_HIDDEN &&
        request.nextUrl.searchParams.get("includeHidden") === "true";

      const resolved = await resolveReadableFileAbsolutePath({
        path: filePath,
        includeHidden,
      });
      const ext = path.extname(resolved.path).slice(1).toLowerCase() || null;
      const mimeType = getMimeTypeForExtension(ext) ?? "application/octet-stream";
      const stream = createReadStream(resolved.absolutePath);

      return new NextResponse(Readable.toWeb(stream) as ReadableStream, {
        headers: {
          "Content-Type": mimeType,
          "Content-Disposition": toAttachmentFilename(resolved.path),
          "Cache-Control": "no-store",
        },
      });
    },
  );
}

