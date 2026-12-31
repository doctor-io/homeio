import { NextResponse } from "next/server";
import { requireElevatedSession } from "@/lib/server/modules/auth/api";
import { createRequestId, logServerAction } from "@/lib/server/logging/logger";
import { runHaAutoSetup } from "@/lib/server/modules/ha/service";
import { ClusterStateError } from "@/lib/server/modules/ha/state";
import { HaActionError } from "@/lib/server/modules/ha/action-error";

export const runtime = "nodejs";

/**
 * Automated setup (elevated): auto-configure both nodes, collect preflight
 * on both, and — only if the report allows — approve admission and exchange
 * the signed receipt/acknowledgment over the pinned setup channel. The
 * standby must have consented at join time. Blocked preflight returns the
 * report issues with no membership change. Manual Advanced flow remains.
 */
export async function POST(request: Request) {
  const apiSession = await requireElevatedSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();
  try {
    return NextResponse.json(
      { data: await runHaAutoSetup() },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    const conflict = err instanceof ClusterStateError;
    logServerAction({ level: "error", layer: "api", action: "settings.ha.setup-auto", status: "error", requestId, message: "HA automated setup failed", error: conflict ? undefined : err });
    return NextResponse.json(
      { error: conflict
          ? "Automated setup could not run in the current state. Check the standby consented to automated setup and both nodes are reachable, or use the manual steps in Advanced."
          : "HA operation failed",
        code: conflict ? "ha_conflict" : "internal_error" },
      { status: conflict ? 409 : 500 },
    );
  }
}
