import "server-only";

import { MCP_ACT_TOOLS, type McpActTool } from "@/lib/server/modules/mcp/act-tools";
import { requestApproval, waitForOutcome, type ApprovalOutcome } from "@/lib/server/modules/mcp/approvals";
import { recordMcpActivity } from "@/lib/server/modules/mcp/keys";
import { MCP_TOOLS, McpToolError, type McpTool } from "@/lib/server/modules/mcp/tools";
import type { McpScope } from "@/lib/shared/contracts/mcp";

// The slice of the Model Context Protocol an assistant needs to use tools over
// plain HTTP: initialize, tools/list, tools/call and ping, answered as JSON.
// No sessions and no server-sent events: every call stands on its own.

export type McpCaller = { id: string; name: string; scope: McpScope };

/** How long a tools/call waits for the owner before answering "still waiting": Claude Desktop gives up near 60 s. */
export const APPROVAL_WAIT_MS = 50_000;

const actionStatus: McpTool = {
  name: "action_status",
  description: "What the owner decided about a request you made, and what came of it. Use the request_id a waiting answer gave you.",
  inputSchema: { type: "object", properties: { request_id: { type: "string" } }, required: ["request_id"] },
  async run(args) {
    const id = typeof args.request_id === "string" ? args.request_id : "";
    if (!id) throw new McpToolError("Give the request_id from the earlier answer.");
    return describeOutcome(await waitForOutcome(id, 0), id);
  },
};

function describeOutcome(outcome: ApprovalOutcome | null, id: string) {
  if (!outcome) {
    return `Still waiting for the owner's answer in Homeio (request ${id}). It expires 2 minutes after you asked. Call action_status again in a moment.`;
  }
  if (outcome.status === "allowed") return `The owner allowed it. ${outcome.result}`;
  if (outcome.status === "failed") return `The owner allowed it, but it failed: ${outcome.result}`;
  if (outcome.status === "denied") return "The owner denied it. Nothing changed. Don't ask again for the same thing unless they tell you to.";
  return "Nobody answered in Homeio within 2 minutes, so nothing changed. The request is gone (or the id is unknown).";
}

async function askOwner(tool: McpActTool, args: Record<string, unknown>, caller: McpCaller) {
  const reason = typeof args.reason === "string" ? args.reason.trim().slice(0, 500) : "";
  if (!reason) throw new McpToolError("Say why in `reason`: the owner reads it before deciding.");
  const request = await tool.prepare(args);
  const id = requestApproval({
    approval: {
      keyId: caller.id,
      keyName: caller.name,
      tool: tool.name,
      title: request.title,
      appId: request.appId,
      logoUrl: request.logoUrl,
      reason,
      happens: request.happens,
    },
    detail: tool.detail(args),
    perform: request.perform,
  });
  return describeOutcome(await waitForOutcome(id, APPROVAL_WAIT_MS), id);
}

const SUPPORTED_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

type JsonRpcRequest = { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: Record<string, unknown> };
type JsonRpcResponse = { jsonrpc: "2.0"; id: string | number | null; result?: unknown; error?: { code: number; message: string } };

const ok = (id: JsonRpcRequest["id"], result: unknown): JsonRpcResponse => ({ jsonrpc: "2.0", id: id ?? null, result });
const fail = (id: JsonRpcRequest["id"], code: number, message: string): JsonRpcResponse => ({
  jsonrpc: "2.0",
  id: id ?? null,
  error: { code, message },
});

async function answer(request: JsonRpcRequest, caller: McpCaller): Promise<JsonRpcResponse | null> {
  const acts = caller.scope === "act";
  // A notification (no id) gets no answer.
  if (request.id === undefined) return null;

  switch (request.method) {
    case "initialize": {
      const asked = typeof request.params?.protocolVersion === "string" ? request.params.protocolVersion : "";
      return ok(request.id, {
        protocolVersion: SUPPORTED_VERSIONS.includes(asked) ? asked : SUPPORTED_VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: "homeio", version: process.env.NEXT_PUBLIC_APP_VERSION ?? "unknown" },
        instructions: acts
          ? "A Homeio home server. Call homeio_overview first, then the app tools for detail. The tools that change something ask the owner in Homeio first: give a clear reason, and nothing happens unless they allow it."
          : "Read-only view of a Homeio home server. Call homeio_overview first, then the app tools for detail.",
      });
    }
    case "ping":
      return ok(request.id, {});
    case "tools/list":
      return ok(request.id, {
        tools: [
          ...MCP_TOOLS.map(({ name, description, inputSchema }) => ({
            name,
            description,
            inputSchema,
            annotations: { readOnlyHint: true },
          })),
          ...(acts
            ? [
                ...MCP_ACT_TOOLS.map(({ name, description, inputSchema, destructive }) => ({
                  name,
                  description,
                  inputSchema,
                  annotations: { readOnlyHint: false, destructiveHint: destructive === true },
                })),
                { name: actionStatus.name, description: actionStatus.description, inputSchema: actionStatus.inputSchema, annotations: { readOnlyHint: true } },
              ]
            : []),
        ],
      });
    case "tools/call": {
      const name = request.params?.name;
      const args = (request.params?.arguments ?? {}) as Record<string, unknown>;
      const tool = [...MCP_TOOLS, ...(acts ? [actionStatus] : [])].find((entry) => entry.name === name);
      // A read-only key never sees these, and gets the same answer as for any unknown name.
      const actTool = acts ? MCP_ACT_TOOLS.find((entry) => entry.name === name) : undefined;
      if (!tool && !actTool) return fail(request.id, -32602, `Unknown tool: ${String(name)}`);
      try {
        if (actTool) {
          // Logged once answered, with the answer: "app_restart jellyfin · you allowed".
          return ok(request.id, { content: [{ type: "text", text: await askOwner(actTool, args, caller) }] });
        }
        await recordMcpActivity(caller.id, tool!.name, tool!.detail?.(args) ?? null).catch(() => undefined);
        return ok(request.id, { content: [{ type: "text", text: await tool!.run(args) }] });
      } catch (error) {
        // A tool error is an answer the assistant can act on, not a protocol failure.
        const message = error instanceof McpToolError ? error.message : `${String(name)} failed: ${error instanceof Error ? error.message : "unknown error"}`;
        return ok(request.id, { content: [{ type: "text", text: message }], isError: true });
      }
    }
    default:
      return fail(request.id, -32601, `Method not found: ${request.method}`);
  }
}

/** One JSON-RPC message or a batch; null when there is nothing to send back. */
export async function handleMcpMessage(body: unknown, caller: McpCaller): Promise<unknown> {
  const valid = (entry: unknown): entry is JsonRpcRequest =>
    Boolean(entry && typeof entry === "object" && (entry as JsonRpcRequest).jsonrpc === "2.0" && typeof (entry as JsonRpcRequest).method === "string");

  if (Array.isArray(body)) {
    const replies = await Promise.all(body.map((entry) => (valid(entry) ? answer(entry, caller) : fail(null, -32600, "Invalid request"))));
    const sent = replies.filter((reply): reply is JsonRpcResponse => reply !== null);
    return sent.length ? sent : null;
  }
  return valid(body) ? answer(body, caller) : fail(null, -32600, "Invalid request");
}
