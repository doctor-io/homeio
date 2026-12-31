import { NextResponse } from "next/server";
import { requireElevatedSession } from "@/lib/server/modules/auth/api";
import { createRequestId, logServerAction } from "@/lib/server/logging/logger";
import { cancelHaPendingPeer } from "@/lib/server/modules/ha/service";

export const runtime = "nodejs";

/** Cancel an outstanding join invitation / pending peer (elevated). */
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
    logServerAction({ level: "error", layer: "api", action: "settings.ha.cancel-pending", status: "error", requestId, message: "HA pending-peer cancel failed", error: err });
    return NextResponse.json(
      { error: "Cancelling the pending peer failed.", code: "internal_error" },
      { status: 500 },
    );
  }
}
