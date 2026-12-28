import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { getHostServiceLogs, HostServiceError } from "@/lib/server/modules/system/system-services";

export const runtime = "nodejs";
const headers = { "Cache-Control": "no-store" };

export async function GET(request: Request) {
  const auth = await requireApiSession(request);
  if (auth.response) return auth.response;
  const unit = new URL(request.url).searchParams.get("unit") ?? "";
  try {
    return NextResponse.json({ data: await getHostServiceLogs(unit) }, { headers });
  } catch (error) {
    if (error instanceof HostServiceError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.statusCode, headers });
    return NextResponse.json({ error: "Could not read the logs of this service." }, { status: 500, headers });
  }
}
