import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { RemoteAccessError, checkName } from "@/lib/server/modules/remote-access/service";

export const runtime = "nodejs";

/** Is <name>.homeio.me free? ?name= */
export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const name = (new URL(request.url).searchParams.get("name") ?? "").trim().toLowerCase();
  try {
    return NextResponse.json({ data: await checkName(name) });
  } catch (err) {
    const status = err instanceof RemoteAccessError ? err.status : 500;
    return NextResponse.json({ error: err instanceof Error ? err.message : "Check failed" }, { status });
  }
}
