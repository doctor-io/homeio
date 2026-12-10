import { beforeEach, describe, expect, it, vi } from "vitest";

const { findMcpKey, isMcpEnabled } = vi.hoisted(() => ({ findMcpKey: vi.fn(), isMcpEnabled: vi.fn() }));
vi.mock("@/lib/server/modules/mcp/keys", () => ({ findMcpKey, isMcpEnabled }));
vi.mock("@/lib/server/modules/mcp/protocol", () => ({ handleMcpMessage: vi.fn(async () => ({ jsonrpc: "2.0", id: 1, result: {} })) }));

import { POST } from "@/app/api/mcp/route";

const post = (headers: Record<string, string> = {}) =>
  POST(new Request("http://homeio.local/api/mcp", { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) }));

describe("POST /api/mcp", () => {
  beforeEach(() => {
    findMcpKey.mockReset();
    isMcpEnabled.mockReset().mockResolvedValue(true);
  });

  it("refuses a request without a known key", async () => {
    findMcpKey.mockResolvedValue(null);
    const response = await post();
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain("Bearer");
  });

  it("refuses every key while AI assistants are turned off", async () => {
    findMcpKey.mockResolvedValue({ id: "k1", name: "Claude", scope: "read" });
    isMcpEnabled.mockResolvedValue(false);
    expect((await post({ authorization: "Bearer hio_mcp_x" })).status).toBe(403);
  });

  it("answers a known key", async () => {
    findMcpKey.mockResolvedValue({ id: "k1", name: "Claude", scope: "read" });
    const response = await post({ authorization: "Bearer hio_mcp_x" });
    expect(response.status).toBe(200);
    expect(findMcpKey).toHaveBeenCalledWith("Bearer hio_mcp_x");
  });
});
