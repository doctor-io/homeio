import { NextResponse } from "next/server";
import { requireElevatedSession } from "@/lib/server/modules/auth/api";
import { createRequestId } from "@/lib/server/logging/logger";
import { haRouteError } from "@/lib/server/http/ha-route-error";
import { runHaAutoSetup } from "@/lib/server/modules/ha/service";

export const runtime = "nodejs";

/**
 * Approve & finish setup (elevated): set up both computers, run the checks
 * on both, and — only if the checks allow it — approve the backup computer
 * and exchange the signed approval over the pinned setup channel. The
 * backup computer must have allowed automatic setup when it joined or
 * afterwards; for one that paired without consent, the admin passes its
 * address and consent is recorded only after its listener proves the local
 * grant. Blocked checks return the problems with no change. The manual
 * expert flow remains.
 */
export async function POST(request: Request) {
  const apiSession = await requireElevatedSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();
  try {
    const body = (await request.json().catch(() => null)) as
      { peerHost?: unknown; peerPort?: unknown } | null;
    const data = await runHaAutoSetup({
      peerHost: typeof body?.peerHost === "string" ? body.peerHost : undefined,
      peerPort: typeof body?.peerPort === "number" ? body.peerPort : undefined,
    });
    return NextResponse.json({ data }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return haRouteError(err, {
      action: "settings.ha.setup-auto",
      operation: "Approving and finishing setup", requestId,
    });
  }
}
