import { findMcpKey, isMcpEnabled } from "@/lib/server/modules/mcp/keys";
import { handleMcpMessage } from "@/lib/server/modules/mcp/protocol";

export const runtime = "nodejs";

// POST /api/mcp — AI assistants (MCP over HTTP). Not under a session: the
// assistant presents its own key (Settings › AI assistants), checked here.

function denied(status: number, message: string) {
  return Response.json(
    { jsonrpc: "2.0", id: null, error: { code: -32001, message } },
    { status, headers: status === 401 ? { "WWW-Authenticate": 'Bearer realm="homeio"' } : undefined },
  );
}

export async function POST(request: Request) {
  const key = await findMcpKey(request.headers.get("authorization"));
  if (!key) return denied(401, "Missing or unknown key. Make one in Homeio: Settings › Integrations › AI assistants.");
  if (!(await isMcpEnabled())) return denied(403, "AI assistants are turned off in Homeio's settings.");

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 });
  }
  const reply = await handleMcpMessage(body, { id: key.id, name: key.name, scope: key.scope === "act" ? "act" : "read" });
  return reply === null ? new Response(null, { status: 202 }) : Response.json(reply, { headers: { "Cache-Control": "no-store" } });
}

/** No server-initiated stream: every answer comes back on the POST. */
export function GET() {
  return new Response(null, { status: 405, headers: { Allow: "POST" } });
}
