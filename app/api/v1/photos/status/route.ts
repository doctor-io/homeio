import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { libraryStatus, scanLibrary } from "@/lib/server/modules/photos/library";

export const runtime = "nodejs";

/** GET — counts and scan progress. */
export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  return NextResponse.json({ data: await libraryStatus() }, { headers: { "Cache-Control": "no-store" } });
}

/** POST — look for new photos now (the scan runs in the background). */
export async function POST(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  void scanLibrary();
  return NextResponse.json({ data: await libraryStatus() }, { status: 202, headers: { "Cache-Control": "no-store" } });
}
