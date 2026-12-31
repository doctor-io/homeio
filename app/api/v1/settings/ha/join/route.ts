import { NextResponse } from "next/server";
import { requireElevatedSession } from "@/lib/server/modules/auth/api";
import { createRequestId, logServerAction } from "@/lib/server/logging/logger";
import { claimHaJoinCode } from "@/lib/server/modules/ha/service";
import { BootstrapError } from "@/lib/server/modules/ha/bootstrap-transport";
import { ClusterStateError } from "@/lib/server/modules/ha/state";
import { HaActionError } from "@/lib/server/modules/ha/action-error";

export const runtime = "nodejs";

/** Claim a join code from the primary. Provisional only: membership still
 * needs preflight approval and admission on both nodes. */
export async function POST(request: Request) {
  const apiSession = await requireElevatedSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();
  try {
    const body = (await request.json().catch(() => null)) as { code?: unknown; autoSetup?: unknown; peerHost?: unknown } | null;
    if (typeof body?.code !== "string" || !body.code) {
      return NextResponse.json({ error: "code is required", code: "validation_error" }, { status: 400 });
    }
    const result = await claimHaJoinCode(body.code, {
      autoSetup: body.autoSetup === true,
      peerHost: typeof body.peerHost === "string" ? body.peerHost : undefined,
    });
    return NextResponse.json({ data: result }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    if (err instanceof HaActionError) {
      logServerAction({ level: "error", layer: "api", action: "settings.ha.join.claim", status: "error", requestId, message: err.message });
      return NextResponse.json({ error: err.message, fields: err.fields, code: "ha_field_error" }, { status: err.status });
    }
    const conflict = err instanceof ClusterStateError;
    const unknown = err instanceof BootstrapError && err.code === "outcome-unknown";
    const rejected = err instanceof BootstrapError && err.code === "rejected";
    logServerAction({ level: "error", layer: "api", action: "settings.ha.join.claim", status: "error", requestId, message: "HA join claim failed", meta: { reason: conflict || err instanceof BootstrapError ? err.code : "unexpected" } });
    return NextResponse.json(
      { error: unknown ? "Pairing outcome is unknown. Check the active node before retrying; do not reset either node."
          : rejected ? "The active node rejected the join request. Check the invitation and pairing status."
          : conflict ? "This join cannot be started in the current state. Check enrollment status before retrying."
          : "HA operation failed. Refresh enrollment status before retrying.",
        code: unknown ? "ha_outcome_unknown" : rejected ? "ha_rejected" : conflict ? "ha_conflict" : "internal_error" },
      { status: unknown || rejected || conflict ? 409 : 500 },
    );
  }
}
