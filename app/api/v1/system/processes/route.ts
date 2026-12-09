import { NextResponse } from "next/server";
import { createRequestId, withServerTiming } from "@/lib/server/logging/logger";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { getProcessList } from "@/lib/server/modules/system/process-monitor";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();

  return withServerTiming(
    { layer: "api", action: "system.processes.get", requestId },
    async () =>
      NextResponse.json(
        { data: await getProcessList() },
        { headers: { "Cache-Control": "no-store" } },
      ),
  );
}
