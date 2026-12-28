import { NextResponse } from "next/server";
import { z } from "zod";
import { handleApiAction } from "@/lib/server/http/api-route";
import { FileHistoryError } from "@/lib/server/modules/files/file-history-policy";
import { FilesPathError } from "@/lib/server/modules/files/path-resolver";
import { FileServiceError } from "@/lib/server/modules/files/service";
import { restoreFileVersion } from "@/lib/server/modules/files/file-history-service";

export const runtime = "nodejs";
const schema = z.object({ path: z.string().min(1).max(1024), id: z.uuid(), expectedMtimeMs: z.number().finite(), confirmed: z.literal(true) }).strict();

export async function POST(request: Request) {
  return handleApiAction(request, { action: "files.history.restore", failure: "Could not restore this version.", knownErrors: [FileHistoryError, FilesPathError, FileServiceError] }, async ({ session }) => {
    const input = schema.safeParse(await request.json().catch(() => null));
    if (!input.success || !request.headers.get("content-type")?.startsWith("application/json")) throw new FileHistoryError("Confirm the file version before restoring.", "invalid_version", 400);
    const data = await restoreFileVersion(session.userId, input.data.path, input.data.id, input.data.expectedMtimeMs);
    return NextResponse.json({ data }, { headers: { "Cache-Control": "no-store" } });
  });
}
