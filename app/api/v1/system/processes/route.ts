import { NextResponse } from "next/server";
import { createRequestId, withServerTiming } from "@/lib/server/logging/logger";
import { listHostProcesses } from "@/lib/server/modules/system/process-service";
import { requireApiSession } from "@/lib/server/modules/auth/api";

export const runtime = "nodejs";

/** GET /api/v1/system/processes — host processes for Monitor › Apps › System. */
export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();

  return withServerTiming({ layer: "api", action: "system.processes.list", requestId }, async () => {
    const data = await listHostProcesses();
    return NextResponse.json({ data }, { headers: { "Cache-Control": "no-store" } });
  });
}
