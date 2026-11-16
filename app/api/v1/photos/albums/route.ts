import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { AlbumError, createAlbum, listAlbums } from "@/lib/server/modules/photos/albums";

export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "no-store" } as const;

export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  return NextResponse.json({ data: await listAlbums() }, { headers: NO_STORE });
}

/** POST { name, photoIds? } */
export async function POST(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  try {
    return NextResponse.json({ data: await createAlbum(await request.json().catch(() => ({}))) }, { status: 201, headers: NO_STORE });
  } catch (error) {
    if (error instanceof AlbumError) return NextResponse.json({ error: error.message, code: "validation_error" }, { status: 400 });
    throw error;
  }
}
