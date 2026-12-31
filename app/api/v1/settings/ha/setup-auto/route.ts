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
 * standby must have consented at join time or afterwards via
 * setup-consent; for a standby that paired without consent, the admin
 * passes its IP (peerHost, optional peerPort) and consent is recorded
 * only after the standby's listener proves the local grant. Blocked
 * preflight returns the report issues with no membership change. Manual
 * Advanced flow remains.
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
    if (err instanceof HaActionError) {
      logServerAction({ level: "error", layer: "api", action: "settings.ha.setup-auto", status: "error", requestId, message: `Approve & finish setup: ${err.message}` });
      return NextResponse.json(
        { error: err.message, fields: err.fields, code: "ha_field_error", operation: "settings.ha.setup-auto" },
        { status: err.status },
      );
    }
    const conflict = err instanceof ClusterStateError;
    logServerAction({ level: "error", layer: "api", action: "settings.ha.setup-auto", status: "error", requestId, message: "HA automated setup failed", meta: conflict ? { haCode: err.code } : undefined, error: conflict ? undefined : err });
    return NextResponse.json(
      { error: conflict
          ? "Approve & finish setup could not run in the current state. Check the standby allowed automated setup (its step 2), both nodes are reachable, and refresh HA status — or use the manual steps in Advanced."
          : "Approve & finish setup failed unexpectedly. Refresh HA status on both nodes before retrying; do not reset either node.",
        code: conflict ? "ha_conflict" : "internal_error", operation: "settings.ha.setup-auto" },
      { status: conflict ? 409 : 500 },
    );
  }
}
