import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { listUsb } from "@/lib/server/modules/machines/usb";

export const runtime = "nodejs";

/** GET — USB devices plugged into this server, to give to a machine. */
export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  return NextResponse.json({ data: await listUsb() }, { headers: { "Cache-Control": "no-store" } });
}
