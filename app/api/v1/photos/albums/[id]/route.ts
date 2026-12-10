import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { addToAlbum, AlbumError, deleteAlbum, removeFromAlbum, renameAlbum } from "@/lib/server/modules/photos/albums";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };
const NO_STORE = { "Cache-Control": "no-store" } as const;

/** PATCH { name? , add?: photoIds, remove?: photoIds } */
export async function PATCH(request: Request, { params }: Context) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const id = (await params).id;
  const body = (await request.json().catch(() => ({}))) as { name?: unknown; add?: unknown; remove?: unknown };
  try {
    if (body.name !== undefined) await renameAlbum(id, body.name);
    if (Array.isArray(body.add)) await addToAlbum(id, body.add);
    if (Array.isArray(body.remove)) await removeFromAlbum(id, body.remove);
    return NextResponse.json({ data: { ok: true } }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof AlbumError) return NextResponse.json({ error: error.message, code: "validation_error" }, { status: 400 });
    throw error;
  }
}

/** DELETE — the album only; its photos stay. */
export async function DELETE(request: Request, { params }: Context) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  await deleteAlbum((await params).id);
  return NextResponse.json({ data: { ok: true } }, { headers: NO_STORE });
}
