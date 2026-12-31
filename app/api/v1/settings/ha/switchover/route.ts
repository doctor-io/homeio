import { NextResponse } from "next/server";
import { requireElevatedSession } from "@/lib/server/modules/auth/api";
import { createRequestId, logServerAction } from "@/lib/server/logging/logger";
import { HaActivationUnavailableError, runHaSwitchover } from "@/lib/server/modules/ha/service";
import { getHaStatus } from "@/lib/server/modules/ha/runtime";
import { ClusterStateError } from "@/lib/server/modules/ha/state";
import { HaActionError } from "@/lib/server/modules/ha/action-error";

export const runtime = "nodejs";

/** Manual switchover/failback to the configured peer. Elevated; long-running. */
export async function POST(request: Request) {
  const apiSession = await requireElevatedSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();
  try {
    const body = await request.json().catch(() => ({})) as { kind?: unknown };
    const kind = body.kind === "failback" ? "failback" : "switchover";
    await runHaSwitchover(kind);
    return NextResponse.json({ data: { status: await getHaStatus() } });
  } catch (err) {
    if (err instanceof HaActivationUnavailableError) {
      return NextResponse.json({ error: err.message, code: "ha_activation_unavailable" }, { status: 503 });
    }
    if (err instanceof HaActionError) {
      logServerAction({ level: "error", layer: "api", action: "settings.ha.switchover", status: "error", requestId, message: err.message });
      return NextResponse.json({ error: err.message, fields: err.fields, code: "ha_field_error" }, { status: err.status });
    }
    console.error("[ha] switchover failed:", err instanceof Error ? err.stack : err);
    const conflict = err instanceof ClusterStateError;
    logServerAction({ level: "error", layer: "api", action: "settings.ha.switchover", status: "error", requestId, message: "HA switchover failed", error: conflict ? undefined : err });
    return NextResponse.json(
      { error: conflict ? "Switchover is not available in the current state" : "HA operation failed", code: conflict ? "ha_conflict" : "internal_error" },
      { status: conflict ? 409 : 500 },
    );
  }
}
