import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { getHostServices, HostServiceError } from "@/lib/server/modules/system/system-services";

export const runtime = "nodejs";
const headers = { "Cache-Control": "no-store" };

export async function GET(request: Request) {
  const auth = await requireApiSession(request);
  if (auth.response) return auth.response;
  try {
    return NextResponse.json({ data: await getHostServices() }, { headers });
  } catch (error) {
    if (error instanceof HostServiceError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.statusCode, headers });
    return NextResponse.json({ error: "Could not read system services." }, { status: 500, headers });
  }
}
