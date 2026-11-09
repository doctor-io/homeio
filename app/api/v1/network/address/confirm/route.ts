import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { confirmIpv4FromHelper } from "@/lib/server/modules/network/helper-client";

export const runtime = "nodejs";

/** POST { checkpoint } — the browser reached the server after the change: keep it. */
export async function POST(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const body = (await request.json().catch(() => ({}))) as { checkpoint?: unknown };
  try {
    return NextResponse.json({ data: await confirmIpv4FromHelper(String(body.checkpoint ?? "")) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not keep the change", code: "network_error" }, { status: 500 });
  }
}
