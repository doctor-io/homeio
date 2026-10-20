import { NextResponse } from "next/server";
import { requireElevatedSession } from "@/lib/server/modules/auth/api";
import { createMcpKey } from "@/lib/server/modules/mcp/keys";

export const runtime = "nodejs";

/**
 * POST /api/v1/mcp/keys { name } — makes a read-only key, returned once.
 * A key lets something outside read the server, so it asks for the password again.
 */
export async function POST(request: Request) {
  const apiSession = await requireElevatedSession(request);
  if (apiSession.response) return apiSession.response;
  const body = (await request.json().catch(() => null)) as { name?: unknown } | null;
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  if (!name) return NextResponse.json({ error: "Give the assistant a name", code: "validation_error" }, { status: 400 });
  return NextResponse.json({ data: await createMcpKey(name) }, { status: 201 });
}
