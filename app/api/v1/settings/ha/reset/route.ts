import { NextResponse } from "next/server";
import { requireElevatedSession } from "@/lib/server/modules/auth/api";
import { createRequestId, logServerAction } from "@/lib/server/logging/logger";
import { resetHaEnrollment } from "@/lib/server/modules/ha/service";

export const runtime = "nodejs";

/** Leave / reset HA on this node (elevated). Archives HA records, never
 * deletes app data. Blocked states return a plain-language reason. */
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
    logServerAction({ level: "error", layer: "api", action: "settings.ha.reset", status: "error", requestId, message: "HA reset failed", error: err });
    return NextResponse.json(
      { error: "Leave/reset failed. No changes were made to your data; check the HA logs and try again.", code: "internal_error" },
      { status: 500 },
    );
  }
}
