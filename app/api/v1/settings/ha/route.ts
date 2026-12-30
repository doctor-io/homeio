import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { createRequestId, logServerAction } from "@/lib/server/logging/logger";
import { getHaStatus } from "@/lib/server/modules/ha/runtime";

export const runtime = "nodejs";

/** HA status is readable on every node (standby management stays available);
 * mutations live on elevated sub-routes. No secrets are ever returned. */
export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;

  const requestId = createRequestId();
  try {
    return NextResponse.json({ data: await getHaStatus() });
  } catch (err) {
    logServerAction({ level: "error", layer: "api", action: "settings.ha.get", status: "error", requestId, message: "Failed to read HA status", error: err });
    return NextResponse.json({ error: "Failed to read HA status", code: "internal_error" }, { status: 500 });
  }
}
