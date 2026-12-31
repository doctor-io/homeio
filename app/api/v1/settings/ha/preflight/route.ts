import { NextResponse } from "next/server";
import { requireElevatedSession } from "@/lib/server/modules/auth/api";
import { createRequestId, logServerAction } from "@/lib/server/logging/logger";
import {
  getHaAdmissionPreflight, runHaAdmissionPreflight, startHaAdmissionPreflight,
} from "@/lib/server/modules/ha/admission-preflight-service";
import { collectHaPreflight } from "@/lib/server/modules/ha/service";
import { ClusterStateError } from "@/lib/server/modules/ha/state";
import { HaActionError } from "@/lib/server/modules/ha/action-error";

export const runtime = "nodejs";
const headers = { "Cache-Control": "no-store" };

/**
 * HA preflight, elevated. Two flows share this route:
 * - no action (or "collect"): collect this node's fresh preflight
 *   measurement for the guided setup; the admin carries it to the peer.
 * - "start" / "exchange" / "status": read-only admission compatibility
 *   exchange; results never approve membership by themselves.
 */
export async function POST(request: Request) {
  const apiSession = await requireElevatedSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();
  try {
    const body = await request.json().catch(() => null) as
      { action?: unknown; config?: unknown; endpoint?: unknown } | null;
    if (body?.action === "start") {
      return NextResponse.json(
        { data: await startHaAdmissionPreflight(body.config, body.endpoint, request.signal) },
        { headers },
      );
    }
    if (body?.action === "exchange") {
      return NextResponse.json(
        { data: await runHaAdmissionPreflight(body.config, request.signal) },
        { headers },
      );
    }
    if (body?.action === "status") {
      return NextResponse.json({ data: await getHaAdmissionPreflight() }, { headers });
    }
    if (body?.action !== undefined && body?.action !== "collect") {
      return NextResponse.json(
        { error: "Unknown preflight action", code: "validation_error" },
        { status: 400, headers },
      );
    }
    return NextResponse.json({ data: await collectHaPreflight() }, { headers });
  } catch (err) {
    if (err instanceof HaActionError) {
      logServerAction({ level: "error", layer: "api", action: "settings.ha.preflight", status: "error", requestId, message: err.message });
      return NextResponse.json({ error: err.message, fields: err.fields, code: "ha_field_error" }, { status: err.status, headers });
    }
    const conflict = err instanceof ClusterStateError;
    logServerAction({ level: "error", layer: "api", action: "settings.ha.preflight", status: "error", requestId, message: "HA preflight collection failed", error: conflict ? undefined : err });
    return NextResponse.json(
      { error: conflict ? "Preflight is not available in the current state" : "HA operation failed", code: conflict ? "ha_conflict" : "internal_error" },
      { status: conflict ? 409 : 500, headers },
    );
  }
}
