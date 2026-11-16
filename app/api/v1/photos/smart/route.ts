import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { setSmart, smartStatus } from "@/lib/server/modules/photos/smart";

export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "no-store" } as const;

/** GET — Faces and search: on or off, the model's state, how many photos are read. */
export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  return NextResponse.json({ data: await smartStatus() }, { headers: NO_STORE });
}

/** PUT { enabled } — on downloads and starts the photo model (about 1 GB, once); off removes its container. */
export async function PUT(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const body = (await request.json().catch(() => ({}))) as { enabled?: unknown };
  return NextResponse.json({ data: await setSmart(body.enabled === true) }, { headers: NO_STORE });
}
