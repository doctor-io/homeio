import "server-only";

import { recordMcpActivity } from "@/lib/server/modules/mcp/keys";
import { MCP_TOOLS, McpToolError } from "@/lib/server/modules/mcp/tools";

// The slice of the Model Context Protocol an assistant needs to use tools over
// plain HTTP: initialize, tools/list, tools/call and ping, answered as JSON.
// No sessions and no server-sent events: every call stands on its own.

const SUPPORTED_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

type JsonRpcRequest = { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: Record<string, unknown> };
type JsonRpcResponse = { jsonrpc: "2.0"; id: string | number | null; result?: unknown; error?: { code: number; message: string } };

const ok = (id: JsonRpcRequest["id"], result: unknown): JsonRpcResponse => ({ jsonrpc: "2.0", id: id ?? null, result });
const fail = (id: JsonRpcRequest["id"], code: number, message: string): JsonRpcResponse => ({
  jsonrpc: "2.0",
  id: id ?? null,
  error: { code, message },
});

async function answer(request: JsonRpcRequest, keyId: string): Promise<JsonRpcResponse | null> {
  // A notification (no id) gets no answer.
  if (request.id === undefined) return null;

  switch (request.method) {
    case "initialize": {
      const asked = typeof request.params?.protocolVersion === "string" ? request.params.protocolVersion : "";
      return ok(request.id, {
        protocolVersion: SUPPORTED_VERSIONS.includes(asked) ? asked : SUPPORTED_VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: "homeio", version: process.env.NEXT_PUBLIC_APP_VERSION ?? "unknown" },
        instructions: "Read-only view of a Homeio home server. Call homeio_overview first, then the app tools for detail.",
      });
    }
    case "ping":
      return ok(request.id, {});
    case "tools/list":
      return ok(request.id, {
        tools: MCP_TOOLS.map(({ name, description, inputSchema }) => ({
          name,
          description,
          inputSchema,
          annotations: { readOnlyHint: true },
        })),
      });
    case "tools/call": {
      const name = request.params?.name;
      const tool = MCP_TOOLS.find((entry) => entry.name === name);
      if (!tool) return fail(request.id, -32602, `Unknown tool: ${String(name)}`);
      const args = (request.params?.arguments ?? {}) as Record<string, unknown>;
      await recordMcpActivity(keyId, tool.name, tool.detail?.(args) ?? null).catch(() => undefined);
      try {
        return ok(request.id, { content: [{ type: "text", text: await tool.run(args) }] });
      } catch (error) {
        // A tool error is an answer the assistant can act on, not a protocol failure.
        const message = error instanceof McpToolError ? error.message : `${tool.name} failed: ${error instanceof Error ? error.message : "unknown error"}`;
        return ok(request.id, { content: [{ type: "text", text: message }], isError: true });
      }
    }
    default:
      return fail(request.id, -32601, `Method not found: ${request.method}`);
  }
}

/** One JSON-RPC message or a batch; null when there is nothing to send back. */
export async function handleMcpMessage(body: unknown, keyId: string): Promise<unknown> {
  const valid = (entry: unknown): entry is JsonRpcRequest =>
    Boolean(entry && typeof entry === "object" && (entry as JsonRpcRequest).jsonrpc === "2.0" && typeof (entry as JsonRpcRequest).method === "string");

  if (Array.isArray(body)) {
    const replies = await Promise.all(body.map((entry) => (valid(entry) ? answer(entry, keyId) : fail(null, -32600, "Invalid request"))));
    const sent = replies.filter((reply): reply is JsonRpcResponse => reply !== null);
    return sent.length ? sent : null;
  }
  return valid(body) ? answer(body, keyId) : fail(null, -32600, "Invalid request");
}
