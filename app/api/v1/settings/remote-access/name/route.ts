import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { RemoteAccessError, checkName, suggestName } from "@/lib/server/modules/remote-access/service";

export const runtime = "nodejs";

/** Is <name>.homeio.me free? ?name= — without it, a free name built from the username: { suggestion } */
export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const name = (new URL(request.url).searchParams.get("name") ?? "").trim().toLowerCase();
  if (!name) return NextResponse.json({ data: { suggestion: await suggestName(apiSession.session.username) } });
  try {
    return NextResponse.json({ data: await checkName(name) });
  } catch (err) {
    const status = err instanceof RemoteAccessError ? err.status : 500;
    return NextResponse.json({ error: err instanceof Error ? err.message : "Check failed" }, { status });
  }
}
