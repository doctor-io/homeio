import { NextResponse } from "next/server";
import { requireElevatedSession } from "@/lib/server/modules/auth/api";
import { createRequestId, logServerAction } from "@/lib/server/logging/logger";
import { runHaSyncNow } from "@/lib/server/modules/ha/service";
import { ClusterStateError } from "@/lib/server/modules/ha/state";
import { HaActionError } from "@/lib/server/modules/ha/action-error";

export const runtime = "nodejs";

/** Manual replication checkpoint to the configured peer. Elevated. */
export async function POST(request: Request) {
  const apiSession = await requireElevatedSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();
  try {
    return NextResponse.json({ data: await runHaSyncNow() });
  } catch (err) {
    if (err instanceof HaActionError) {
      logServerAction({ level: "error", layer: "api", action: "settings.ha.sync", status: "error", requestId, message: err.message });
      return NextResponse.json({ error: err.message, fields: err.fields, code: "ha_field_error" }, { status: err.status });
    }
    console.error("[ha] sync failed:", err instanceof Error ? err.stack : err);
    const conflict = err instanceof ClusterStateError;
    logServerAction({ level: "error", layer: "api", action: "settings.ha.sync", status: "error", requestId, message: "HA sync failed", error: conflict ? undefined : err });
    return NextResponse.json(
      { error: conflict ? "Sync is not available in the current state" : "HA operation failed", code: conflict ? "ha_conflict" : "internal_error" },
      { status: conflict ? 409 : 500 },
    );
  }
}
