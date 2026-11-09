import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/db/drizzle", () => ({ db: {} }));
vi.mock("@/lib/server/storage/data-root", () => ({ resolveStoreStacksRoot: () => "/tmp" }));

import { seal, unseal } from "@/lib/server/modules/system/settings-export";

describe("settings export file", () => {
  it("opens only with its password, and hides what it holds", () => {
    const json = JSON.stringify({ format: "homeio-settings", secret: "cloudflare-token-123" });
    const file = seal(json, "a long password");
    expect(file.includes(Buffer.from("cloudflare-token-123"))).toBe(false);
    expect(unseal(file, "a long password")).toBe(json);
    expect(() => unseal(file, "wrong password")).toThrow("Wrong password");
    expect(() => unseal(Buffer.from("not a homeio file at all, clearly not"), "x")).toThrow("not a Homeio settings file");
  });
});
