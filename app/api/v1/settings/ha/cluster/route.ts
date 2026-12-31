import { NextResponse } from "next/server";
import { requireElevatedSession } from "@/lib/server/modules/auth/api";
import { createRequestId, logServerAction } from "@/lib/server/logging/logger";
import { createHaCluster } from "@/lib/server/modules/ha/service";
import { getHaStatus } from "@/lib/server/modules/ha/runtime";
import { ClusterStateError } from "@/lib/server/modules/ha/state";

export const runtime = "nodejs";

/** Create a single-member cluster from this standalone node. Elevated. */
export async function POST(request: Request) {
  const apiSession = await requireElevatedSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();
  try {
    await createHaCluster();
    return NextResponse.json({ data: await getHaStatus() });
  } catch (err) {
    const conflict = err instanceof ClusterStateError;
    logServerAction({ level: "error", layer: "api", action: "settings.ha.cluster.create", status: "error", requestId, message: "HA cluster creation failed", meta: conflict ? { haCode: err.code } : undefined, error: conflict ? undefined : err });
    return NextResponse.json(
      { error: conflict ? "That HA operation is not available in the current state" : "HA operation failed", code: conflict ? "ha_conflict" : "internal_error" },
      { status: conflict ? 409 : 500 },
    );
  }
}
