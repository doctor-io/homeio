import { NextResponse } from "next/server";
import { requireElevatedSession } from "@/lib/server/modules/auth/api";
import { createRequestId } from "@/lib/server/logging/logger";
import { haRouteError } from "@/lib/server/http/ha-route-error";
import { resetHaEnrollment } from "@/lib/server/modules/ha/service";

export const runtime = "nodejs";

/** Leave / reset the backup-computer setup on this computer (elevated).
 * Archives the setup records, never deletes app data. */
export async function POST(request: Request) {
  const apiSession = await requireElevatedSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();
  try {
    return NextResponse.json(
      { data: await resetHaEnrollment() },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return haRouteError(err, {
      action: "settings.ha.reset",
      operation: "Leaving the backup-computer setup", requestId,
    });
  }
}
