import { describe, expect, it } from "vitest";
import { manageSubtitle, mcpConfig } from "@/modules/settings/components/sections/ai-assistants-dialog";

describe("AI assistant configs", () => {
  it("bridges Claude Desktop through mcp-remote with the key, allowing plain http only when needed", () => {
    const local = JSON.parse(mcpConfig("desktop", "hio_mcp_k", "http://homeio.local/api/mcp"));
    expect(local.mcpServers.homeio.command).toBe("npx");
    expect(local.mcpServers.homeio.args).toEqual(["-y", "mcp-remote@0.15.1", "http://homeio.local/api/mcp", "--header", "Authorization: Bearer hio_mcp_k", "--allow-http"]);
    const secure = JSON.parse(mcpConfig("desktop", "hio_mcp_k", "https://home.example.com/api/mcp"));
    expect(secure.mcpServers.homeio.args).not.toContain("--allow-http");
  });

  it("gives Claude Code one command over HTTP", () => {
    expect(mcpConfig("code", "hio_mcp_k", "https://h/api/mcp")).toBe(
      'claude mcp add --transport http homeio https://h/api/mcp --header "Authorization: Bearer hio_mcp_k"',
    );
  });
});

describe("manageSubtitle", () => {
  const key = (name: string, scope: "read" | "act") => ({ id: name, name, keyHint: "abcd", scope, createdAt: "", lastUsedAt: null, requestsToday: 0 });

  it("says who can act, as the board does", () => {
    expect(manageSubtitle([])).toBe("No assistant can read this server yet.");
    expect(manageSubtitle([key("A", "read"), key("B", "read")])).toBe("2 assistants can read this server. None can change it.");
    expect(manageSubtitle([key("Claude on my Mac", "act"), key("B", "read")])).toBe(
      "2 assistants. Claude on my Mac can also act, after asking you each time.",
    );
    expect(manageSubtitle([key("A", "act"), key("B", "act"), key("C", "act")])).toBe("3 assistants. A, B and C can also act, after asking you each time.");
  });
});
