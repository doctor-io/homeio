import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { GoogleDriveError } from "@/lib/server/modules/files/google-drive";
import { getDriveAbout } from "@/lib/server/modules/files/google-drive-api";

export const runtime = "nodejs";

/** GET /api/v1/files/google-drive/:id/about — whose Drive and how full. */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const { id } = await context.params;
  try {
    return NextResponse.json({ data: await getDriveAbout(id) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const status = error instanceof GoogleDriveError ? error.statusCode : 500;
    return NextResponse.json({ error: error instanceof Error ? error.message : "Drive didn’t answer" }, { status });
  }
}
