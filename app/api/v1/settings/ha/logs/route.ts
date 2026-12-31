import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { createRequestId, logServerAction } from "@/lib/server/logging/logger";
import { getHaAuditLog } from "@/lib/server/modules/ha/service";
import { ClusterStateError } from "@/lib/server/modules/ha/state";

export const runtime = "nodejs";

/**
 * HA audit log (bounded ring, newest first). Readable with a normal session
 * on every node — standby/quarantined management stays available, like the
 * status route. Entries are sanitized by construction (strict audit schema
 * + field whitelist in the service): no secrets, join codes, tokens, paths
 * or free-form error text. Mutations remain on elevated sub-routes.
 */
export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;

  const requestId = createRequestId();
  try {
    const data = await getHaAuditLog();
    return NextResponse.json({ data }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    if (err instanceof ClusterStateError && err.code === "busy") {
      // A busy record is transient, not a log failure: serve an empty log
      // with a notice (the service snapshot read should already prevent
      // this; never spam ERROR for it).
      logServerAction({ level: "warn", layer: "api", action: "settings.ha.logs.get", status: "error", requestId, message: "Backup-computer activity log busy; served empty log with notice" });
      return NextResponse.json(
        { data: { enabled: true, events: [], lost: 0, notice: "The activity log is busy right now. Nothing is wrong — refresh in a few seconds." } },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    logServerAction({ level: "error", layer: "api", action: "settings.ha.logs.get", status: "error", requestId, message: "Failed to read backup-computer activity log", error: err });
    return NextResponse.json({ error: "Could not read the activity log. Nothing has been changed. Refresh and try again.", code: "internal_error" }, { status: 500 });
  }
}
