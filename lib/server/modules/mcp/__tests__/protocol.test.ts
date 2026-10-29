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

const { restart } = vi.hoisted(() => ({ restart: vi.fn(async () => "Started (operation op1).") }));
vi.mock("@/lib/server/modules/mcp/act-tools", () => ({
  MCP_ACT_TOOLS: [
    {
      name: "app_restart",
      description: "d",
      inputSchema: { type: "object", properties: {}, required: ["app", "reason"] },
      detail: (args: { app?: string }) => args.app ?? null,
      prepare: async (args: { app?: string }) => ({
        title: `restart ${args.app}`,
        appId: args.app,
        logoUrl: null,
        happens: "It restarts.",
        perform: restart,
      }),
    },
  ],
}));

import { clearApprovals, decideApproval, listPendingApprovals } from "@/lib/server/modules/mcp/approvals";
import { APPROVAL_WAIT_MS, handleMcpMessage } from "@/lib/server/modules/mcp/protocol";

const READER = { id: "k1", name: "Reader", scope: "read" as const };
const ACTOR = { id: "k2", name: "Claude on my Mac", scope: "act" as const };
type ToolReply = { result: { isError?: boolean; content: { text: string }[] } };
const text = (reply: unknown) => (reply as ToolReply).result.content[0].text;

const call = (method: string, params?: unknown, id: number | undefined = 1) => ({ jsonrpc: "2.0", id, method, params });

describe("MCP protocol", () => {
  beforeEach(() => {
    recordMcpActivity.mockClear();
    restart.mockClear();
    clearApprovals();
    vi.useRealTimers();
  });

  it("agrees on a protocol version and says it has tools", async () => {
    const reply = (await handleMcpMessage(call("initialize", { protocolVersion: "2025-03-26" }), READER)) as { result: { protocolVersion: string; capabilities: object } };
    expect(reply.result.protocolVersion).toBe("2025-03-26");
    expect(reply.result.capabilities).toEqual({ tools: {} });
    const other = (await handleMcpMessage(call("initialize", { protocolVersion: "1999-01-01" }), READER)) as { result: { protocolVersion: string } };
    expect(other.result.protocolVersion).toBe("2025-06-18");
  });

  it("lists the tools as read-only", async () => {
    const reply = (await handleMcpMessage(call("tools/list"), READER)) as { result: { tools: { name: string; annotations: object }[] } };
    expect(reply.result.tools.map((tool) => tool.name)).toEqual(["homeio_overview", "app_info"]);
    expect(reply.result.tools[0].annotations).toEqual({ readOnlyHint: true });
  });

  it("runs a tool, logs it, and turns a tool error into an answer", async () => {
    const good = (await handleMcpMessage(call("tools/call", { name: "homeio_overview" }), READER)) as { result: { content: { text: string }[] } };
    expect(good.result.content[0].text).toBe("all good");
    const bad = (await handleMcpMessage(call("tools/call", { name: "app_info", arguments: { app: "nope" } }), READER)) as { result: { isError: boolean; content: { text: string }[] } };
    expect(bad.result.isError).toBe(true);
    expect(bad.result.content[0].text).toContain("nope");
    expect(recordMcpActivity).toHaveBeenCalledWith("k1", "app_info", "nope");
  });

  it("answers nothing to a notification and an error to an unknown method", async () => {
    expect(await handleMcpMessage({ jsonrpc: "2.0", method: "notifications/initialized" }, READER)).toBeNull();
    const reply = (await handleMcpMessage(call("resources/list"), READER)) as { error: { code: number } };
    expect(reply.error.code).toBe(-32601);
  });

  it("hides the acting tools from a read-only key, and refuses them", async () => {
    const list = (await handleMcpMessage(call("tools/list"), READER)) as { result: { tools: { name: string }[] } };
    expect(list.result.tools.map((tool) => tool.name)).not.toContain("app_restart");
    const reply = (await handleMcpMessage(call("tools/call", { name: "app_restart", arguments: { app: "jellyfin", reason: "x" } }), READER)) as { error: { code: number } };
    expect(reply.error.code).toBe(-32602);
    expect(listPendingApprovals()).toEqual([]);
  });

  it("asks the owner, and only Allow runs the action", async () => {
    const list = (await handleMcpMessage(call("tools/list"), ACTOR)) as { result: { tools: { name: string }[] } };
    expect(list.result.tools.map((tool) => tool.name)).toEqual(["homeio_overview", "app_info", "app_restart", "action_status"]);

    const asking = handleMcpMessage(call("tools/call", { name: "app_restart", arguments: { app: "jellyfin", reason: "It crashed." } }), ACTOR);
    await vi.waitFor(() => expect(listPendingApprovals()).toHaveLength(1));
    const [pending] = listPendingApprovals();
    expect(pending).toMatchObject({ keyName: "Claude on my Mac", title: "restart jellyfin", reason: "It crashed.", happens: "It restarts." });
    expect(restart).not.toHaveBeenCalled();

    await decideApproval(pending.id, true);
    expect(text(await asking)).toBe("The owner allowed it. Started (operation op1).");
    expect(restart).toHaveBeenCalledTimes(1);
    expect(recordMcpActivity).toHaveBeenCalledWith("k2", "app_restart", "jellyfin · you allowed");
    // Answered once: a second click does nothing.
    expect(await decideApproval(pending.id, true)).toBeNull();
    expect(restart).toHaveBeenCalledTimes(1);
  });

  it("does nothing on Deny", async () => {
    const asking = handleMcpMessage(call("tools/call", { name: "app_restart", arguments: { app: "jellyfin", reason: "x" } }), ACTOR);
    await vi.waitFor(() => expect(listPendingApprovals()).toHaveLength(1));
    await decideApproval(listPendingApprovals()[0].id, false);
    expect(text(await asking)).toContain("denied");
    expect(restart).not.toHaveBeenCalled();
    expect(recordMcpActivity).toHaveBeenCalledWith("k2", "app_restart", "jellyfin · you denied");
  });

  it("refuses a request without a reason", async () => {
    const reply = await handleMcpMessage(call("tools/call", { name: "app_restart", arguments: { app: "jellyfin" } }), ACTOR);
    expect((reply as ToolReply).result.isError).toBe(true);
    expect(listPendingApprovals()).toEqual([]);
  });

  it("stops waiting before the client gives up, then action_status tells the answer", async () => {
    vi.useFakeTimers();
    const asking = handleMcpMessage(call("tools/call", { name: "app_restart", arguments: { app: "jellyfin", reason: "x" } }), ACTOR);
    await vi.advanceTimersByTimeAsync(APPROVAL_WAIT_MS);
    const waiting = text(await asking);
    expect(waiting).toContain("Still waiting");
    const id = /request (\S+)\)/.exec(waiting)![1];

    await decideApproval(id, true);
    const status = await handleMcpMessage(call("tools/call", { name: "action_status", arguments: { request_id: id } }), ACTOR);
    expect(text(status)).toContain("allowed");

    // Unanswered requests expire after two minutes.
    const late = handleMcpMessage(call("tools/call", { name: "app_restart", arguments: { app: "plex", reason: "x" } }), ACTOR);
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(text(await late)).toContain("Still waiting");
    expect(listPendingApprovals()).toEqual([]);
    expect(recordMcpActivity).toHaveBeenCalledWith("k2", "app_restart", "plex · nobody answered");
  });
});
