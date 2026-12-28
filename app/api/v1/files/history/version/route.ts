import { NextResponse } from "next/server";
import { z } from "zod";
import { handleApiAction } from "@/lib/server/http/api-route";
import { FileHistoryError } from "@/lib/server/modules/files/file-history-policy";
import { FilesPathError } from "@/lib/server/modules/files/path-resolver";
import { previewFileVersion } from "@/lib/server/modules/files/file-history-service";

export const runtime = "nodejs";
export async function GET(request: Request) {
  return handleApiAction(request, { action: "files.history.version.get", failure: "Could not read this version.", knownErrors: [FileHistoryError, FilesPathError] }, async ({ session }) => {
    const query = new URL(request.url).searchParams;
    const input = z.object({ path: z.string().min(1).max(1024), id: z.uuid() }).safeParse({ path: query.get("path"), id: query.get("id") });
    if (!input.success) throw new FileHistoryError("Choose a valid version.", "invalid_version", 400);
    return NextResponse.json({ data: await previewFileVersion(session.userId, input.data.path, input.data.id) }, { headers: { "Cache-Control": "no-store" } });
  });
}
