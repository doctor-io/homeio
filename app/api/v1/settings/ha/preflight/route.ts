import { NextResponse } from "next/server";
import { requireElevatedSession } from "@/lib/server/modules/auth/api";
import { getHaAdmissionPreflight, runHaAdmissionPreflight, startHaAdmissionPreflight } from "@/lib/server/modules/ha/admission-preflight-service";
import { ClusterStateError } from "@/lib/server/modules/ha/state";

export const runtime = "nodejs";
const headers = { "Cache-Control": "no-store" };

/** Read-only compatibility results, not membership admission. */
export async function POST(request: Request) {
  const auth = await requireElevatedSession(request);
  if (auth.response) return auth.response;
  try {
    const body = await request.json() as { action?: unknown; config?: unknown; endpoint?: unknown } | null;
    if (body?.action === "start") {
      return NextResponse.json({ data: await startHaAdmissionPreflight(body.config, body.endpoint, request.signal) }, { headers });
    }
    if (body?.action === "exchange") {
      return NextResponse.json({ data: await runHaAdmissionPreflight(body.config, request.signal) }, { headers });
    }
    if (body?.action === "status") {
      return NextResponse.json({ data: await getHaAdmissionPreflight() }, { headers });
    }
    return NextResponse.json({ error: "Unknown preflight action", code: "validation_error" }, { status: 400, headers });
  } catch (error) {
    const conflict = error instanceof ClusterStateError;
    return NextResponse.json({ error: "Preflight could not be completed. Check the pending pairing, private endpoint and local storage configuration.",
      code: conflict ? "ha_conflict" : "ha_preflight_failed" }, { status: conflict ? 409 : 500, headers });
  }
}
