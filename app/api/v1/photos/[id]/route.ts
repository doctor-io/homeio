import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { albumsOf } from "@/lib/server/modules/photos/albums";
import { peopleIn } from "@/lib/server/modules/photos/smart";
import { getPhoto, setFavorite } from "@/lib/server/modules/photos/library";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Context) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const id = (await params).id;
  const photo = await getPhoto(id);
  if (!photo) return NextResponse.json({ error: "No such photo", code: "not_found" }, { status: 404 });
  return NextResponse.json({ data: { ...photo, albums: await albumsOf(id), people: await peopleIn(id) } }, { headers: { "Cache-Control": "no-store" } });
}

/** PATCH { favorite: boolean } */
export async function PATCH(request: Request, { params }: Context) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const body = (await request.json().catch(() => ({}))) as { favorite?: unknown };
  if (typeof body.favorite !== "boolean") return NextResponse.json({ error: "Nothing to change", code: "validation_error" }, { status: 400 });
  const photo = await setFavorite((await params).id, body.favorite);
  if (!photo) return NextResponse.json({ error: "No such photo", code: "not_found" }, { status: 404 });
  return NextResponse.json({ data: photo }, { headers: { "Cache-Control": "no-store" } });
}
