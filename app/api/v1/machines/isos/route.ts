import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { listIsos } from "@/lib/server/modules/machines/create";

export const runtime = "nodejs";

/** GET — ISO files in Files, to install Windows or another system from. */
export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  return NextResponse.json({ data: await listIsos() }, { headers: { "Cache-Control": "no-store" } });
}
