import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { getAppAvailability } from "@/lib/server/modules/apps/availability-history";

export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ appId: string }> }) {
  const auth = await requireApiSession(request);
  if (auth.response) return auth.response;
  const { appId } = await context.params;
  return NextResponse.json({ data: getAppAvailability(appId) }, { headers: { "Cache-Control": "no-store" } });
}
