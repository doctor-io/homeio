import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { PushError, sendTestPush } from "@/lib/server/modules/notifications/push";

export const runtime = "nodejs";

/** POST { id }: a test push to that phone. */
export async function POST(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  try {
    const body = (await request.json().catch(() => ({}))) as { id?: unknown };
    await sendTestPush(String(body.id ?? ""));
    return NextResponse.json({ data: { ok: true } });
  } catch (error) {
    if (error instanceof PushError) return NextResponse.json({ error: error.message, code: "push_error" }, { status: error.status });
    throw error;
  }
}
