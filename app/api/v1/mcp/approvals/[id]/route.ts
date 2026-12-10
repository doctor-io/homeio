import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { decideApproval } from "@/lib/server/modules/mcp/approvals";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

/**
 * POST /api/v1/mcp/approvals/:id { allow: boolean } — the owner's answer.
 * Allow runs the action before answering; 404 once it is answered or expired.
 */
export async function POST(request: Request, context: Context) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const { id } = await context.params;
  const body = (await request.json().catch(() => null)) as { allow?: unknown } | null;
  if (typeof body?.allow !== "boolean") {
    return NextResponse.json({ error: "Say allow: true or false", code: "validation_error" }, { status: 400 });
  }
  const outcome = await decideApproval(id, body.allow);
  if (!outcome) {
    return NextResponse.json({ error: "This request was already answered or has expired", code: "not_found" }, { status: 404 });
  }
  return NextResponse.json({ data: outcome });
}
