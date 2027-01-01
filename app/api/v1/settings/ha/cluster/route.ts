import { NextResponse } from "next/server";
import { requireElevatedSession } from "@/lib/server/modules/auth/api";
import { createRequestId } from "@/lib/server/logging/logger";
import { haRouteError } from "@/lib/server/http/ha-route-error";
import { createHaCluster } from "@/lib/server/modules/ha/service";
import { getHaStatus } from "@/lib/server/modules/ha/runtime";

export const runtime = "nodejs";

/** Make this computer the main computer. Elevated. */
export async function POST(request: Request) {
  const apiSession = await requireElevatedSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();
  try {
    await createHaCluster();
    return NextResponse.json({ data: await getHaStatus() });
  } catch (err) {
    return haRouteError(err, {
      action: "settings.ha.cluster.create",
      operation: "Making this computer the main computer", requestId,
    });
  }
}
