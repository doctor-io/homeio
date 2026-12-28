import { NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import { FileHistoryError } from "@/lib/server/modules/files/file-history-policy";
import { FilesPathError } from "@/lib/server/modules/files/path-resolver";
import { readFileHistory } from "@/lib/server/modules/files/file-history-service";

export const runtime = "nodejs";
export async function GET(request: Request) {
  return handleApiAction(request, { action: "files.history.get", failure: "Could not read version history.", knownErrors: [FileHistoryError, FilesPathError] }, async ({ session }) => {
    const filePath = new URL(request.url).searchParams.get("path");
    if (!filePath) throw new FileHistoryError("Choose a file.", "invalid_path", 400);
    return NextResponse.json({ data: await readFileHistory(session.userId, filePath) }, { headers: { "Cache-Control": "no-store" } });
  });
}
