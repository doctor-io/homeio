import { type NextRequest, NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import { fileStream } from "@/lib/server/http/file-stream";
import { serverEnv } from "@/lib/server/env";
import { isHeic } from "@/lib/shared/media-types";
import { imageThumb } from "@/lib/server/modules/files/image-thumb";
import {
  FileServiceError,
  readFileForViewer,
  resolveReadableFileAbsolutePath,
} from "@/lib/server/modules/files/service";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const response = await handleApiAction(
    request,
    {
      action: "files.asset.get",
      failure: "Unable to stream file asset",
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
          { status: 400 },
        );
      }

      const details = await readFileForViewer({
        path: filePath,
        includeHidden: serverEnv.FILES_ALLOW_HIDDEN,
      });
      if (
        details.mode !== "image" &&
        details.mode !== "pdf" &&
        details.mode !== "video" &&
        details.mode !== "audio"
      ) {
        return NextResponse.json(
          {
            error: "Unsupported asset preview type",
            code: "unsupported_file",
          },
          {
            status: 415,
          },
        );
      }

      const resolved = await resolveReadableFileAbsolutePath({
        path: filePath,
        includeHidden: serverEnv.FILES_ALLOW_HIDDEN,
      });

      // For video/audio files, support HTTP Range requests so the browser
      // can seek without downloading the whole file first.
      if (details.mode === "video" || details.mode === "audio") {
        const rangeHeader = request.headers.get("range");
        const { absolutePath } = resolved;
        const fileSize = details.sizeBytes;

        if (rangeHeader) {
          const [startStr, endStr] = rangeHeader.replace(/bytes=/, "").split("-");
          const start = parseInt(startStr, 10);
          const end = endStr ? parseInt(endStr, 10) : fileSize - 1;
          const chunkSize = end - start + 1;

          return new NextResponse(fileStream(absolutePath, { start, end }), {
            status: 206,
            headers: {
              "Content-Range": `bytes ${start}-${end}/${fileSize}`,
              "Accept-Ranges": "bytes",
              "Content-Length": String(chunkSize),
              "Content-Type": details.mimeType ?? "application/octet-stream",
              "Cache-Control": "no-store",
            },
          });
        }

        return new NextResponse(fileStream(absolutePath), {
          status: 200,
          headers: {
            "Accept-Ranges": "bytes",
            "Content-Length": String(fileSize),
            "Content-Type": details.mimeType ?? "application/octet-stream",
            "Cache-Control": "no-store",
          },
        });
      }

      // The grid asks for a small version. Its address carries the file's date, so
      // it can be cached: a changed picture has a new address. One that cannot be
      // made small is sent as it is.
      if (details.mode === "image" && request.nextUrl.searchParams.has("thumb")) {
        const thumb = await imageThumb(resolved.absolutePath, request.signal);
        if (thumb) {
          return new NextResponse(thumb, {
            headers: {
              "Cache-Control": "private, max-age=604800, immutable",
              "Content-Type": "image/webp",
              "X-Content-Type-Options": "nosniff",
            },
          });
        }
      }

      if (isHeic(resolved.absolutePath)) {
        const picture = await imageThumb(resolved.absolutePath, request.signal, 2048);
        if (picture) {
          return new NextResponse(picture, {
            headers: { "Cache-Control": "no-store", "Content-Type": "image/webp", "X-Content-Type-Options": "nosniff" },
          });
        }
      }

      return new NextResponse(fileStream(resolved.absolutePath), {
        status: 200,
        headers: {
          "Cache-Control": "no-store",
          // An SVG opened on its own address could run script as Homeio.
          ...(details.mimeType === "image/svg+xml"
            ? { "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; frame-ancestors 'self'; sandbox" }
            : {}),
          "Content-Type": details.mimeType ?? "application/octet-stream",
          "Content-Length": String(details.sizeBytes),
          "X-Content-Type-Options": "nosniff",
        },
      });
    },
  );
  // next.config.mjs sends no policy here, so every answer needs one.
  if (!response.headers.has("Content-Security-Policy")) {
    response.headers.set("Content-Security-Policy", "frame-ancestors 'self'");
  }
  return response;
}
