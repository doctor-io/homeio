import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { getHaHardwareCheck } from "@/lib/server/modules/ha/service";

export const runtime = "nodejs";

/** Minimum-spec hardware check shown before joining (session read). */
export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  return NextResponse.json(
    { data: await getHaHardwareCheck() },
    { headers: { "Cache-Control": "no-store" } },
  );
}
