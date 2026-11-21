import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { listBackupSources } from "@/lib/server/modules/onboarding/restore";

export const runtime = "nodejs";

/** GET — backups that can be restored: on this server and on plugged-in USB disks. */
export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  return NextResponse.json({ data: await listBackupSources() });
}
