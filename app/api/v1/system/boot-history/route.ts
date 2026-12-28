import { NextResponse } from "next/server";
import { createRequestId, withServerTiming } from "@/lib/server/logging/logger";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { getBootHistory } from "@/lib/server/modules/system/boot-history";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  return withServerTiming({ layer: "api", action: "system.boot-history.list", requestId: createRequestId() }, async () => {
    const data = await getBootHistory();
    return NextResponse.json({ data }, { headers: { "Cache-Control": "no-store" } });
  });
}
