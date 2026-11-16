import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { listPeople } from "@/lib/server/modules/photos/smart";

export const runtime = "nodejs";

/** GET ?hidden=1 — people found in the photos, most photographed first. */
export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const hidden = new URL(request.url).searchParams.get("hidden") === "1";
  return NextResponse.json({ data: await listPeople(hidden) }, { headers: { "Cache-Control": "no-store" } });
}
