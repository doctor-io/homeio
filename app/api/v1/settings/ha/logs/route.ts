import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { createRequestId, logServerAction } from "@/lib/server/logging/logger";
import { getHaAuditLog } from "@/lib/server/modules/ha/service";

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
    logServerAction({ level: "error", layer: "api", action: "settings.ha.logs.get", status: "error", requestId, message: "Failed to read HA log", error: err });
    return NextResponse.json({ error: "Failed to read HA log", code: "internal_error" }, { status: 500 });
  }
}
