import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { personPhotos, updatePerson } from "@/lib/server/modules/photos/smart";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

/** GET — the photos this person is in. */
export async function GET(request: Request, { params }: Context) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  return NextResponse.json({ data: await personPhotos((await params).id) }, { headers: { "Cache-Control": "no-store" } });
}

/** PATCH { name?, hidden? } */
export async function PATCH(request: Request, { params }: Context) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  await updatePerson((await params).id, (await request.json().catch(() => ({}))) as { name?: unknown; hidden?: unknown });
  return NextResponse.json({ data: { ok: true } }, { headers: { "Cache-Control": "no-store" } });
}
