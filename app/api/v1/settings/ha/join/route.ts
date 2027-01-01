import { NextResponse } from "next/server";
import { requireElevatedSession } from "@/lib/server/modules/auth/api";
import { createRequestId } from "@/lib/server/logging/logger";
import { haRouteError } from "@/lib/server/http/ha-route-error";
import { claimHaJoinCode } from "@/lib/server/modules/ha/service";

export const runtime = "nodejs";

/** Join with a code from the main computer. Pairing only: the backup
 * computer still needs checks and approval on both computers. */
export async function POST(request: Request) {
  const apiSession = await requireElevatedSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();
  try {
    const body = (await request.json().catch(() => null)) as { code?: unknown; autoSetup?: unknown; peerHost?: unknown } | null;
    if (typeof body?.code !== "string" || !body.code) {
      return NextResponse.json(
        { error: "Paste the joining code from the main computer first.", code: "validation_error" },
        { status: 400 },
      );
    }
    const result = await claimHaJoinCode(body.code, {
      autoSetup: body.autoSetup === true,
      peerHost: typeof body.peerHost === "string" ? body.peerHost : undefined,
    });
    return NextResponse.json({ data: result }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return haRouteError(err, {
      action: "settings.ha.join.claim", operation: "Joining", requestId,
    });
  }
}
