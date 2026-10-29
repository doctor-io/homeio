import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { listPendingApprovals } from "@/lib/server/modules/mcp/approvals";

export const runtime = "nodejs";

/** GET /api/v1/mcp/approvals — what AI assistants are waiting for the owner to allow or deny. */
export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  return NextResponse.json({ data: listPendingApprovals() }, { headers: { "Cache-Control": "no-store" } });
}
