import { Readable } from "node:stream";
import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { openAppBackup } from "@/lib/server/modules/apps/app-backup";

export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ appId: string; backupId: string }> }) {
  const auth = await requireApiSession(request);
  if (auth.response) return auth.response;
  const { appId, backupId } = await context.params;
  try {
    const { stream, size } = await openAppBackup(appId, backupId);
    return new Response(Readable.toWeb(stream) as ReadableStream, { headers: {
      "Content-Type": "application/gzip",
      "Content-Disposition": `attachment; filename="${backupId}.tar.gz"`,
      "Content-Length": String(size),
      "Cache-Control": "no-store",
    } });
  } catch {
    return NextResponse.json({ error: "App backup not found" }, { status: 404 });
  }
}
