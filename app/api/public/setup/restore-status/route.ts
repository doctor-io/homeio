import { type NextRequest, NextResponse } from "next/server";
import { readSetupRestoreStatus } from "@/lib/server/modules/onboarding/restore";

export const runtime = "nodejs";

/** The wizard's restore, read back across the restart; the restore id is the key. */
export async function GET(request: NextRequest) {
  const restoreId = request.nextUrl.searchParams.get("restoreId") ?? "";
  return NextResponse.json({ data: restoreId ? await readSetupRestoreStatus(restoreId) : null });
}
