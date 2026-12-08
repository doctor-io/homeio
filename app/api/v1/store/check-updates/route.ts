import { NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import { logServerAction } from "@/lib/server/logging/logger";
import { checkAllAppsForUpdates } from "@/lib/server/modules/store/service";

export const runtime = "nodejs";

/**
 * POST /api/v1/store/check-updates
 *
 * Checks for updates for all installed apps by inspecting Docker images.
 * Updates the database with fresh update status.
 *
 * This should be called:
 * - When the user opens the Store
 * - Manually via a "Check for Updates" button
 * - Optionally in background every 6-12 hours
 */
export async function POST(request: Request) {
  return handleApiAction(
    request,
    {
      action: "store.check-updates.post",
      failure: "Failed to check for updates",
      failureCode: "internal_error",
    },
    async ({ requestId }) => {
      const results = await checkAllAppsForUpdates();

      const updatesAvailable = results.filter((r) => r.updateAvailable).length;

      logServerAction({
        level: "info",
        layer: "api",
        action: "store.check-updates.post.response",
        status: "success",
        requestId,
        message: `Checked ${results.length} apps, ${updatesAvailable} updates available`,
      });

      return NextResponse.json({
        data: results,
        meta: {
          totalApps: results.length,
          updatesAvailable,
        },
      });
    },
  );
}
