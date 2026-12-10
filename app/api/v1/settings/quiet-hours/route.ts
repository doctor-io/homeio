import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { readQuietHours, writeQuietHours } from "@/lib/server/modules/notifications/quiet-hours";

export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "no-store" } as const;

export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  return NextResponse.json({ data: await readQuietHours() }, { headers: NO_STORE });
}

/** PUT a QuietHours; anything out of shape falls back to the default for that field. */
export async function PUT(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const data = await writeQuietHours(await request.json().catch(() => ({})));
  return NextResponse.json({ data }, { headers: NO_STORE });
}
