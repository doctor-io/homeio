import { NextResponse } from "next/server";
import { requireElevatedSession } from "@/lib/server/modules/auth/api";
import { createRequestId, logServerAction } from "@/lib/server/logging/logger";
import {
  acceptHaAdmission, acknowledgeHaAdmission, approveHaPeer, buildHaEvidence,
  discardHaPendingCheckpoint,
} from "@/lib/server/modules/ha/service";
import { ClusterStateError } from "@/lib/server/modules/ha/state";

export const runtime = "nodejs";

/**
 * Admission workflow, elevated admin only. The admin carries signed/
 * measured JSON between nodes (preflight evidence, admission receipt,
 * acknowledgment); every step re-verifies signatures, freshness and scope
 * locally, so the transfer channel does not need to be trusted.
 * Actions: build-evidence | approve (primary) | accept (standby) |
 * acknowledge (primary) | discard-pending (recovery).
 */
export async function POST(request: Request) {
  const apiSession = await requireElevatedSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();
  try {
    const body = await request.json().catch(() => null) as Record<string, unknown> | null;
    if (!body || typeof body.action !== "string") {
      return NextResponse.json({ error: "action is required", code: "validation_error" }, { status: 400 });
    }
    switch (body.action) {
      case "build-evidence":
        return NextResponse.json({ data: buildHaEvidence(body as never) });
      case "approve":
        return NextResponse.json({ data: {
          receipt: await approveHaPeer(body as never),
        } });
      case "accept":
        return NextResponse.json({ data: {
          acknowledgment: await acceptHaAdmission(body as never),
        } });
      case "acknowledge":
        await acknowledgeHaAdmission(body as never);
        return NextResponse.json({ data: { acknowledged: true } });
      case "discard-pending":
        await discardHaPendingCheckpoint();
        return NextResponse.json({ data: { discarded: true } });
      default:
        return NextResponse.json({ error: "unknown action", code: "validation_error" }, { status: 400 });
    }
  } catch (err) {
    const conflict = err instanceof ClusterStateError;
    logServerAction({ level: "error", layer: "api", action: "settings.ha.admission", status: "error", requestId, message: "HA admission operation failed", error: conflict ? undefined : err });
    return NextResponse.json(
      { error: conflict ? "That HA operation is not available in the current state" : "HA operation failed", code: conflict ? "ha_conflict" : "internal_error" },
      { status: conflict ? 409 : 500 },
    );
  }
}
