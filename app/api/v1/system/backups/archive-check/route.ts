import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { getBackupArchiveCheck, startLatestBackupArchiveCheck } from "@/lib/server/modules/system/backup-archive-check";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const session = await requireApiSession(request);
  if (session.response) return session.response;
  return NextResponse.json({ data: getBackupArchiveCheck() }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const session = await requireApiSession(request);
  if (session.response) return session.response;
  try {
    const result = await startLatestBackupArchiveCheck();
    if (!result) return NextResponse.json({ error: "There is no completed local backup to check." }, { status: 404 });
    return NextResponse.json({ data: result }, { status: 202, headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Could not start the archive check." }, { status: 500 });
  }
}
