import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { isMcpEnabled, listMcpActivity, listMcpKeys, setMcpEnabled } from "@/lib/server/modules/mcp/keys";
import type { McpOverview } from "@/lib/shared/contracts/mcp";

export const runtime = "nodejs";

async function overview(): Promise<McpOverview> {
  const [enabled, keys, activity] = await Promise.all([isMcpEnabled(), listMcpKeys(), listMcpActivity()]);
  return { enabled, keys, activity };
}

/** GET /api/v1/mcp — the AI assistants dialog: the switch, the keys, what they looked at. */
export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  return NextResponse.json({ data: await overview() });
}

/** PUT /api/v1/mcp { enabled } — "Allow AI assistants". */
export async function PUT(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const body = (await request.json().catch(() => null)) as { enabled?: unknown } | null;
  if (typeof body?.enabled !== "boolean") {
    return NextResponse.json({ error: "enabled must be a boolean", code: "validation_error" }, { status: 400 });
  }
  await setMcpEnabled(body.enabled);
  return NextResponse.json({ data: await overview() });
}
