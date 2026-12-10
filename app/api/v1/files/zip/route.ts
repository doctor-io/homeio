import { spawn } from "node:child_process";
import path from "node:path";
import { type NextRequest, NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import { serverEnv } from "@/lib/server/env";
import { logServerAction } from "@/lib/server/logging/logger";
import {
  FileServiceError,
  resolveDownloadableFolderAbsolutePath,
} from "@/lib/server/modules/files/service";

export const runtime = "nodejs";
// Zip can take a while for large folders
export const maxDuration = 120;

function toAttachmentFilename(name: string) {
  const safe = name.replaceAll('"', "").replaceAll("/", "_");
  return `attachment; filename="${safe}.zip"`;
}

export async function GET(request: NextRequest) {
  return handleApiAction(
    request,
    {
      action: "files.zip.get",
      failure: "Unable to zip folder",
      failureCode: "internal_error",
      knownErrors: [FileServiceError],
    },
    async ({ requestId }) => {
      const folderPath = request.nextUrl.searchParams.get("path");
      if (!folderPath) {
        return NextResponse.json(
          { error: "Missing folder path", code: "invalid_path" },
          { status: 400 },
        );
      }

      const includeHidden =
        serverEnv.FILES_ALLOW_HIDDEN &&
        request.nextUrl.searchParams.get("includeHidden") === "true";

      const resolved = await resolveDownloadableFolderAbsolutePath({
        path: folderPath,
        includeHidden,
      });

      // Stream the zip output directly using system zip
      // `zip -r - <folderName>` in the parent directory writes to stdout
      const proc = spawn("zip", ["-r", "-", resolved.folderName], {
        cwd: resolved.parentAbsolutePath,
        stdio: ["ignore", "pipe", "pipe"],
      });

      proc.stderr.on("data", (chunk: Buffer) => {
        logServerAction({
          level: "warn",
          layer: "api",
          action: "files.zip.get",
          requestId,
          message: `zip stderr: ${chunk.toString()}`,
        });
      });

      // Wait for the first byte before answering: a missing zip binary or a
      // zip that dies at once gets an error reply, not an empty 200.
      const firstChunk = await new Promise<Buffer>((resolve, reject) => {
        proc.stdout.once("data", (chunk: Buffer) => {
          proc.stdout.pause();
          resolve(chunk);
        });
        proc.once("error", reject);
        proc.once("close", (code) => {
          reject(new Error(`zip exited with code ${code} before any output`));
        });
      });

      const zipStream = new ReadableStream({
        start(controller) {
          controller.enqueue(firstChunk);
          proc.stdout.on("data", (chunk: Buffer) => {
            controller.enqueue(chunk);
          });
          proc.on("close", (code) => {
            if (code === 0) {
              controller.close();
            } else {
              controller.error(new Error(`zip exited with code ${code}`));
            }
          });
          proc.stdout.resume();
        },
        cancel() {
          proc.kill();
        },
      });

      const folderBaseName = path.basename(resolved.folderName);

      return new NextResponse(zipStream, {
        status: 200,
        headers: {
          "Content-Type": "application/zip",
          "Content-Disposition": toAttachmentFilename(folderBaseName),
          "Cache-Control": "no-store",
          "Transfer-Encoding": "chunked",
        },
      });
    },
  );
}
