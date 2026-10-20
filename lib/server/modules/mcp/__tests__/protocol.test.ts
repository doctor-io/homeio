import { beforeEach, describe, expect, it, vi } from "vitest";

const { recordMcpActivity } = vi.hoisted(() => ({ recordMcpActivity: vi.fn(async () => undefined) }));
vi.mock("@/lib/server/modules/mcp/keys", () => ({ recordMcpActivity }));
vi.mock("@/lib/server/modules/mcp/tools", () => {
  class McpToolError extends Error {}
  return {
    McpToolError,
    MCP_TOOLS: [
      { name: "homeio_overview", description: "d", inputSchema: { type: "object", properties: {} }, run: async () => "all good" },
      {
        name: "app_info",
        description: "d",
        inputSchema: { type: "object", properties: {} },
        detail: (args: { app?: string }) => args.app ?? null,
        run: async () => {
          throw new McpToolError('No installed app "nope".');
        },
      },
    ],
  };
});

import { handleMcpMessage } from "@/lib/server/modules/mcp/protocol";

const call = (method: string, params?: unknown, id: number | undefined = 1) => ({ jsonrpc: "2.0", id, method, params });

describe("MCP protocol", () => {
  beforeEach(() => recordMcpActivity.mockClear());

  it("agrees on a protocol version and says it has tools", async () => {
    const reply = (await handleMcpMessage(call("initialize", { protocolVersion: "2025-03-26" }), "k1")) as { result: { protocolVersion: string; capabilities: object } };
    expect(reply.result.protocolVersion).toBe("2025-03-26");
    expect(reply.result.capabilities).toEqual({ tools: {} });
    const other = (await handleMcpMessage(call("initialize", { protocolVersion: "1999-01-01" }), "k1")) as { result: { protocolVersion: string } };
    expect(other.result.protocolVersion).toBe("2025-06-18");
  });

  it("lists the tools as read-only", async () => {
    const reply = (await handleMcpMessage(call("tools/list"), "k1")) as { result: { tools: { name: string; annotations: object }[] } };
    expect(reply.result.tools.map((tool) => tool.name)).toEqual(["homeio_overview", "app_info"]);
    expect(reply.result.tools[0].annotations).toEqual({ readOnlyHint: true });
  });

  it("runs a tool, logs it, and turns a tool error into an answer", async () => {
    const good = (await handleMcpMessage(call("tools/call", { name: "homeio_overview" }), "k1")) as { result: { content: { text: string }[] } };
    expect(good.result.content[0].text).toBe("all good");
    const bad = (await handleMcpMessage(call("tools/call", { name: "app_info", arguments: { app: "nope" } }), "k1")) as { result: { isError: boolean; content: { text: string }[] } };
    expect(bad.result.isError).toBe(true);
    expect(bad.result.content[0].text).toContain("nope");
    expect(recordMcpActivity).toHaveBeenCalledWith("k1", "app_info", "nope");
  });

  it("answers nothing to a notification and an error to an unknown method", async () => {
    expect(await handleMcpMessage({ jsonrpc: "2.0", method: "notifications/initialized" }, "k1")).toBeNull();
    const reply = (await handleMcpMessage(call("resources/list"), "k1")) as { error: { code: number } };
    expect(reply.error.code).toBe(-32601);
  });
});
