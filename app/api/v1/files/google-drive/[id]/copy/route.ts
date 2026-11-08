import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { GoogleDriveError } from "@/lib/server/modules/files/google-drive";
import { copyDriveItemToServer } from "@/lib/server/modules/files/google-drive-api";

export const runtime = "nodejs";

/** POST /api/v1/files/google-drive/:id/copy {fileId} — into Downloads, in the background. */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const { id } = await context.params;
  const body = (await request.json().catch(() => ({}))) as { fileId?: unknown };
  if (typeof body.fileId !== "string" || !body.fileId) {
    return NextResponse.json({ error: "fileId is required" }, { status: 400 });
  }
  try {
    return NextResponse.json({ data: await copyDriveItemToServer(id, body.fileId) }, { status: 202 });
  } catch (error) {
    const status = error instanceof GoogleDriveError ? error.statusCode : 500;
    return NextResponse.json({ error: error instanceof Error ? error.message : "The copy didn’t start" }, { status });
  }
}
