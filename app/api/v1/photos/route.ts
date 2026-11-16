import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { listPhotos, scanIfStale } from "@/lib/server/modules/photos/library";

export const runtime = "nodejs";

/** GET ?before=<iso>&limit=200&filter=all|favorites|videos — newest first. */
export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const params = new URL(request.url).searchParams;
  const filter = params.get("filter");
  const before = params.get("before");
  if (!before) scanIfStale();
  const data = await listPhotos({
    before: before && !Number.isNaN(Date.parse(before)) ? before : null,
    limit: Number(params.get("limit")) || 200,
    filter: filter === "favorites" || filter === "videos" ? filter : "all",
    album: params.get("album"),
    ids: params.get("ids")?.split(",").filter(Boolean),
  });
  return NextResponse.json({ data }, { headers: { "Cache-Control": "no-store" } });
}
