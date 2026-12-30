import { NextResponse } from "next/server";
import { requireElevatedSession } from "@/lib/server/modules/auth/api";
import { createRequestId, logServerAction } from "@/lib/server/logging/logger";
import { claimHaJoinCode } from "@/lib/server/modules/ha/service";
import { getHaStatus } from "@/lib/server/modules/ha/runtime";
import { ClusterStateError } from "@/lib/server/modules/ha/state";

export const runtime = "nodejs";

/** Claim a join code from the primary. Provisional only: membership still
 * needs preflight approval and admission on both nodes. */
export async function POST(request: Request) {
  const apiSession = await requireElevatedSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();
  try {
    const body = (await request.json().catch(() => null)) as { code?: unknown } | null;
    if (typeof body?.code !== "string" || !body.code) {
      return NextResponse.json({ error: "code is required", code: "validation_error" }, { status: 400 });
    }
    await claimHaJoinCode(body.code);
    return NextResponse.json({ data: await getHaStatus() });
  } catch (err) {
    const conflict = err instanceof ClusterStateError;
    logServerAction({ level: "error", layer: "api", action: "settings.ha.join.claim", status: "error", requestId, message: "HA join claim failed", error: conflict ? undefined : err });
    return NextResponse.json(
      { error: conflict ? "That HA operation is not available in the current state" : "HA operation failed", code: conflict ? "ha_conflict" : "internal_error" },
      { status: conflict ? 409 : 500 },
    );
  }
}
