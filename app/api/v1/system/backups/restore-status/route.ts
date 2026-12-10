import { NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import type { NextRequest } from "next/server";
import { readSystemRestoreOutcome } from "@/lib/server/modules/system/backup-service";

export const runtime = "nodejs";

/**
 * How the last restore ended, as the restore script wrote it down. The screen
 * reads this when the server comes back, because a restore that failed and one
 * that worked both end with the server answering again.
 */
export async function GET(request: NextRequest) {
  return handleApiAction(
    request,
    {
      action: "system.backups.restore-status.get",
      failure: "Failed to read the restore outcome",
    },
    async () => {
      const outcome = await readSystemRestoreOutcome();
      return NextResponse.json(
        { data: outcome },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    },
  );
}
