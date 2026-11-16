import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { searchPhotos } from "@/lib/server/modules/photos/smart";

export const runtime = "nodejs";

/** GET ?q=words — by what is in the photo (when Faces and search is on), its place and the people in it. */
export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const q = (new URL(request.url).searchParams.get("q") ?? "").slice(0, 200);
  try {
    return NextResponse.json({ data: await searchPhotos(q) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Search failed", code: "search_failed" }, { status: 502 });
  }
}
