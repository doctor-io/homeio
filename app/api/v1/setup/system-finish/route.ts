import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { readSystemFinishState } from "@/lib/server/modules/system/system-finish";

export const runtime = "nodejs";

/** Whether the system part of the update is still being applied (the 2.0 welcome card shows it). */
export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  return NextResponse.json({ data: { state: await readSystemFinishState() } });
}
