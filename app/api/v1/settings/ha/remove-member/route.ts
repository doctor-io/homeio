import { NextResponse } from "next/server";
import { requireElevatedSession } from "@/lib/server/modules/auth/api";
import { createRequestId, logServerAction } from "@/lib/server/logging/logger";
import { removeHaMember } from "@/lib/server/modules/ha/service";

export const runtime = "nodejs";

/** Remove another cluster member (elevated, primary only, trust revoked). */
export async function POST(request: Request) {
  const apiSession = await requireElevatedSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();
  try {
    const body = (await request.json().catch(() => null)) as { peerNodeId?: unknown } | null;
    if (typeof body?.peerNodeId !== "string") {
      return NextResponse.json({ error: "Choose which member to remove.", code: "invalid_request" }, { status: 400 });
    }
    return NextResponse.json(
      { data: await removeHaMember(body.peerNodeId) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    logServerAction({ level: "error", layer: "api", action: "settings.ha.remove-member", status: "error", requestId, message: "HA member removal failed", error: err });
    return NextResponse.json(
      { error: "Removing the member failed. Membership was not changed.", code: "internal_error" },
      { status: 500 },
    );
  }
}
