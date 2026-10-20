import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { deleteMcpKey } from "@/lib/server/modules/mcp/keys";

export const runtime = "nodejs";

/** DELETE /api/v1/mcp/keys/[keyId] — the key stops working at once. */
export async function DELETE(request: Request, context: { params: Promise<{ keyId: string }> }) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  await deleteMcpKey((await context.params).keyId);
  return NextResponse.json({ data: { ok: true } });
}
