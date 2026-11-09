import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/modules/system/settings-store", () => ({}));
vi.mock("@/lib/server/logging/logger", () => ({ logServerAction: vi.fn() }));

import { checkWebhook, maskUrl, webhookBody } from "@/lib/server/modules/notifications/webhooks";

const n = { title: "Jellyfin stopped", body: "Restarted it.", kind: "error" as const, category: "apps" as const, createdAt: "2026-11-09T14:31:00Z" };

describe("webhooks", () => {
  it("shapes the body for each service", () => {
    expect(webhookBody("discord", n, "homeio")).toEqual({ content: "**Jellyfin stopped** · homeio\nRestarted it." });
    expect(webhookBody("slack", n, "homeio")).toEqual({ text: "*Jellyfin stopped* · homeio\nRestarted it." });
    expect(webhookBody("json", n, "homeio")).toMatchObject({ title: "Jellyfin stopped", category: "apps", server: "homeio" });
  });

  it("hides the secret part of an address", () => {
    expect(maskUrl("https://discord.com/api/webhooks/123/abc")).toBe("https://discord.com/…");
  });

  it("refuses what it cannot send", () => {
    expect(() => checkWebhook({ url: "discord.com/x", categories: ["apps"] })).toThrow("https://");
    expect(() => checkWebhook({ url: "ftp://x.y", categories: ["apps"] })).toThrow("http");
    expect(() => checkWebhook({ url: "https://x.y", categories: [] })).toThrow("at least one");
    expect(checkWebhook({ url: "https://x.y/h", format: "nope", categories: ["apps", "bogus"] })).toEqual({ url: "https://x.y/h", format: "json", categories: ["apps"] });
  });
});
