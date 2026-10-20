import { describe, expect, it } from "vitest";
import { mcpConfig } from "@/modules/settings/components/sections/ai-assistants-dialog";

describe("AI assistant configs", () => {
  it("bridges Claude Desktop through mcp-remote with the key, allowing plain http only when needed", () => {
    const local = JSON.parse(mcpConfig("desktop", "hio_mcp_k", "http://homeio.local/api/mcp"));
    expect(local.mcpServers.homeio.command).toBe("npx");
    expect(local.mcpServers.homeio.args).toEqual(["-y", "mcp-remote", "http://homeio.local/api/mcp", "--header", "Authorization: Bearer hio_mcp_k", "--allow-http"]);
    const secure = JSON.parse(mcpConfig("desktop", "hio_mcp_k", "https://home.example.com/api/mcp"));
    expect(secure.mcpServers.homeio.args).not.toContain("--allow-http");
  });

  it("gives Claude Code one command over HTTP", () => {
    expect(mcpConfig("code", "hio_mcp_k", "https://h/api/mcp")).toBe(
      'claude mcp add --transport http homeio https://h/api/mcp --header "Authorization: Bearer hio_mcp_k"',
    );
  });
});
