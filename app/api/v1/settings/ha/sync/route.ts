import { NextResponse } from "next/server";
import { requireElevatedSession } from "@/lib/server/modules/auth/api";
import { createRequestId } from "@/lib/server/logging/logger";
import { haRouteError } from "@/lib/server/http/ha-route-error";
import { runHaSyncNow } from "@/lib/server/modules/ha/service";

export const runtime = "nodejs";

/** Copy the latest data to the backup computer now. Elevated. */
export async function POST(request: Request) {
  const apiSession = await requireElevatedSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();
  try {
    return NextResponse.json({ data: await runHaSyncNow() });
  } catch (err) {
    return haRouteError(err, {
      action: "settings.ha.sync", operation: "Copying the latest data", requestId,
    });
  }
}
