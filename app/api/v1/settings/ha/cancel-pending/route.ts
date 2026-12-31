import { NextResponse } from "next/server";
import { requireElevatedSession } from "@/lib/server/modules/auth/api";
import { createRequestId } from "@/lib/server/logging/logger";
import { haRouteError } from "@/lib/server/http/ha-route-error";
import { cancelHaPendingPeer } from "@/lib/server/modules/ha/service";

export const runtime = "nodejs";

/** Cancel a joining code that has not been used yet (elevated). */
export async function POST(request: Request) {
  const apiSession = await requireElevatedSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();
  try {
    return NextResponse.json(
      { data: await cancelHaPendingPeer() },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return haRouteError(err, {
      action: "settings.ha.cancel-pending",
      operation: "Cancelling the waiting computer", requestId,
    });
  }
}
