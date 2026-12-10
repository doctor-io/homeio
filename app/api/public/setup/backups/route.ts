import { NextResponse } from "next/server";
import { SetupClosedError, listSetupBackups } from "@/lib/server/modules/onboarding/restore";

export const runtime = "nodejs";

/** Before the first account: the backups the wizard could restore. */
export async function GET() {
  try {
    return NextResponse.json({ data: await listSetupBackups() });
  } catch (error) {
    if (error instanceof SetupClosedError) return NextResponse.json({ error: error.message }, { status: 403 });
    throw error;
  }
}
