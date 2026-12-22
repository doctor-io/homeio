import { readFile } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { previewFile, thumbsDir } from "@/lib/server/modules/photos/library";

export const runtime = "nodejs";

const ID = /^[0-9a-f-]{36}$/;

/** GET — the small WebP made at index time; ?size=large for the viewer's preview. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const id = (await params).id;
  if (!ID.test(id)) return NextResponse.json({ error: "No such photo", code: "not_found" }, { status: 404 });
  const large = new URL(request.url).searchParams.get("size") === "large";
  try {
    const file = large ? await previewFile(id) : path.join(thumbsDir(), `${id}.webp`);
    if (!file) throw new Error("no preview");
    // A file edited in place keeps its id: Photos puts the size in the address, an album cover may lag by a day.
    return new NextResponse(new Uint8Array(await readFile(file)), { headers: { "Content-Type": "image/webp", "Cache-Control": "private, max-age=86400" } });
  } catch {
    return NextResponse.json({ error: "No picture for this one yet", code: "not_found" }, { status: 404 });
  }
}
