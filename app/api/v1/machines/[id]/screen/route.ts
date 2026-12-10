import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { knownIds, screenThumb } from "@/lib/server/modules/machines/libvirt";

export const runtime = "nodejs";

/** GET — what a running machine shows now, small, for its card. */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const { id } = await context.params;
  if (!(await knownIds()).includes(id)) return NextResponse.json({ error: "No such machine." }, { status: 404 });
  const image = await screenThumb(id);
  if (!image) return new NextResponse(null, { status: 204 });
  return new NextResponse(new Uint8Array(image), { headers: { "Content-Type": "image/webp", "Cache-Control": "no-store" } });
}
