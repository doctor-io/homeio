import { NextResponse } from "next/server";
import { requireElevatedSession } from "@/lib/server/modules/auth/api";
import { createRequestId, logServerAction } from "@/lib/server/logging/logger";
import { grantHaAutoSetupConsent } from "@/lib/server/modules/ha/service";
import { ClusterStateError } from "@/lib/server/modules/ha/state";
import { HaActionError } from "@/lib/server/modules/ha/action-error";

export const runtime = "nodejs";

/**
 * Allow automated setup on this (standby) node after pairing (elevated):
 * the recovery path for a node that joined without automated-setup
 * consent. Records the grant durably in the join intent and starts the
 * pinned setup listener; the primary can then finish setup from its
 * step 2 by entering this node's IP. Consent is only ever granted here,
 * by this node's admin — never inferred by the primary.
 */
export async function POST(request: Request) {
  const apiSession = await requireElevatedSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();
  try {
    return NextResponse.json(
      { data: await grantHaAutoSetupConsent() },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    if (err instanceof HaActionError) {
      logServerAction({ level: "error", layer: "api", action: "settings.ha.setup-consent", status: "error", requestId, message: `Allow automated setup: ${err.message}` });
      return NextResponse.json(
        { error: err.message, fields: err.fields, code: "ha_field_error", operation: "settings.ha.setup-consent" },
        { status: err.status },
      );
    }
    const conflict = err instanceof ClusterStateError;
    logServerAction({ level: "error", layer: "api", action: "settings.ha.setup-consent", status: "error", requestId, message: "HA automated-setup consent failed", meta: conflict ? { haCode: err.code } : undefined, error: conflict ? undefined : err });
    return NextResponse.json(
      { error: conflict
          ? "Allow automated setup could not run in the current state. It runs on a paired standby that is waiting for admission — refresh HA status and check step 2, or use the manual steps in Advanced."
          : "Allow automated setup failed unexpectedly. Refresh HA status before retrying; do not reset either node.",
        code: conflict ? "ha_conflict" : "internal_error", operation: "settings.ha.setup-consent" },
      { status: conflict ? 409 : 500 },
    );
  }
}
