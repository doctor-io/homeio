import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { listSignIns } from "@/lib/server/modules/auth/devices";

export const runtime = "nodejs";

/** GET /api/v1/auth/sign-ins — the latest sign-in attempts, for Settings › Security. */
export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  return NextResponse.json({ data: await listSignIns() }, { headers: { "Cache-Control": "no-store" } });
}
