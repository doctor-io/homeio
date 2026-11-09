import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { listSystemBackups } from "@/lib/server/modules/system/backup-service";
import { copyBackupOffsite } from "@/lib/server/modules/system/offsite-backup";

export const runtime = "nodejs";
export const maxDuration = 300;

/** POST — "Copy now": the newest backup, to the saved place. */
export async function POST(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const latest = (await listSystemBackups()).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  if (!latest) return NextResponse.json({ error: "There is no backup to copy yet", code: "not_found" }, { status: 404 });
  try {
    const where = await copyBackupOffsite(latest.backupPath, true);
    return NextResponse.json({ data: { copiedTo: where } }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "The copy failed", code: "copy_failed" }, { status: 502 });
  }
}
