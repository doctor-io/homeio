import { NextResponse } from "next/server";
import { requireElevatedSession } from "@/lib/server/modules/auth/api";
import { createRequestId } from "@/lib/server/logging/logger";
import { haRouteError } from "@/lib/server/http/ha-route-error";
import { setHaReplicationInterval } from "@/lib/server/modules/ha/service";

export const runtime = "nodejs";

/** Automatic-copy interval: whole minutes 1-60, or null for Off. Saved on
 * both paired computers and applied immediately. Elevated. */
export async function POST(request: Request) {
  const apiSession = await requireElevatedSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();
  try {
    const body = await request.json().catch(() => null) as
      { replicationIntervalMinutes?: unknown } | null;
    return NextResponse.json({
      data: await setHaReplicationInterval(body?.replicationIntervalMinutes),
    });
  } catch (err) {
    return haRouteError(err, {
      action: "settings.ha.interval",
      operation: "Saving the automatic-copy interval",
      requestId,
    });
  }
}
