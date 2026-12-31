import { NextResponse } from "next/server";
import { requireElevatedSession } from "@/lib/server/modules/auth/api";
import { createRequestId } from "@/lib/server/logging/logger";
import { haRouteError } from "@/lib/server/http/ha-route-error";
import { removeHaMember } from "@/lib/server/modules/ha/service";

export const runtime = "nodejs";

/** Remove the other computer from the pair (elevated, main computer only). */
export async function POST(request: Request) {
  const apiSession = await requireElevatedSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();
  try {
    const body = (await request.json().catch(() => null)) as { peerNodeId?: unknown } | null;
    if (typeof body?.peerNodeId !== "string") {
      return NextResponse.json({ error: "Choose which computer to remove.", code: "invalid_request" }, { status: 400 });
    }
    return NextResponse.json(
      { data: await removeHaMember(body.peerNodeId) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return haRouteError(err, {
      action: "settings.ha.remove-member",
      operation: "Removing the other computer", requestId,
    });
  }
}
