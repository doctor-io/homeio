import { NextResponse } from "next/server";
import { requireElevatedSession } from "@/lib/server/modules/auth/api";
import { createRequestId } from "@/lib/server/logging/logger";
import { haRouteError } from "@/lib/server/http/ha-route-error";
import { runHaSwitchover } from "@/lib/server/modules/ha/service";
import { getHaStatus } from "@/lib/server/modules/ha/runtime";

export const runtime = "nodejs";

/** Switch to the backup computer, or switch back. Elevated; long-running. */
export async function POST(request: Request) {
  const apiSession = await requireElevatedSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();
  const body = await request.json().catch(() => ({})) as { kind?: unknown };
  const kind = body.kind === "failback" ? "failback" : "switchover";
  try {
    await runHaSwitchover(kind);
    return NextResponse.json({ data: { status: await getHaStatus() } });
  } catch (err) {
    return haRouteError(err, {
      action: "settings.ha.switchover",
      operation: kind === "failback" ? "Switching back" : "Switching to the backup computer",
      requestId,
    });
  }
}
