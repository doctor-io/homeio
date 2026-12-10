import { readFile } from "node:fs/promises";
import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { faceThumb } from "@/lib/server/modules/photos/smart";

export const runtime = "nodejs";

const ID = /^[0-9a-f-]{36}$/;

/** GET — the face, cropped square from its photo. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const id = (await params).id;
  const file = ID.test(id) ? await faceThumb(id).catch(() => null) : null;
  if (!file) return NextResponse.json({ error: "No such face", code: "not_found" }, { status: 404 });
  return new NextResponse(new Uint8Array(await readFile(file)), { headers: { "Content-Type": "image/webp", "Cache-Control": "private, max-age=86400" } });
}
