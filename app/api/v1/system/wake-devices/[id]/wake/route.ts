import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { wakeDevice, WakeError } from "@/lib/server/modules/system/wake-on-lan";

export const runtime = "nodejs";

/** POST /api/v1/system/wake-devices/:id/wake — send the magic packet. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  try {
    const data = await wakeDevice((await params).id);
    return NextResponse.json({ data }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof WakeError) return NextResponse.json({ error: error.message, code: "not_found" }, { status: 404 });
    return NextResponse.json({ error: "Could not send the wake-up packet", code: "internal_error" }, { status: 500 });
  }
}
