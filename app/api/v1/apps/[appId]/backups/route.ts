import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { AppBackupError, listAppBackups, runAppBackup } from "@/lib/server/modules/apps/app-backup";
import { BackupRunningError } from "@/lib/server/modules/system/backup-service";

export const runtime = "nodejs";
type Context = { params: Promise<{ appId: string }> };

export async function GET(request: Request, context: Context) {
  const auth = await requireApiSession(request);
  if (auth.response) return auth.response;
  const { appId } = await context.params;
  try {
    return NextResponse.json({ data: await listAppBackups(appId) }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Could not list app backups" }, { status: 400 });
  }
}

export async function POST(request: Request, context: Context) {
  const auth = await requireApiSession(request);
  if (auth.response) return auth.response;
  const { appId } = await context.params;
  try {
    return NextResponse.json({ data: await runAppBackup(appId) }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof AppBackupError || error instanceof BackupRunningError) return NextResponse.json({ error: error.message }, { status: 409 });
    return NextResponse.json({ error: "App backup failed. Check the server logs and available storage." }, { status: 500 });
  }
}
