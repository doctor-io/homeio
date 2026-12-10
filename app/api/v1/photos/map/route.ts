import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { mapPoints } from "@/lib/server/modules/photos/library";

export const runtime = "nodejs";

/** GET — every photo with a position: [{ id, lat, lon, place }]. */
export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  return NextResponse.json({ data: await mapPoints() }, { headers: { "Cache-Control": "no-store" } });
}
