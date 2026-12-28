import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("node:os", async (importOriginal) => ({
  ...await importOriginal<typeof import("node:os")>(),
  networkInterfaces: () => ({
    lo: [{ family: "IPv4", internal: true, address: "127.0.0.1" }],
    eth0: [{ family: "IPv4", internal: false, address: "192.0.2.10" }],
  }),
}));

import {
  buildTunnelUrl,
  resolveOriginHost,
  toSubdomain,
} from "@/lib/server/modules/integrations/cloudflare-tunnel-exposure";

describe("cloudflare tunnel exposure", () => {
  it("turns app names into DNS labels", () => {
    expect(toSubdomain("Home Assistant")).toBe("home-assistant");
    expect(toSubdomain("  Nextcloud!  ")).toBe("nextcloud");
    expect(toSubdomain("2FAuth")).toBe("2fauth");
    expect(toSubdomain("--weird--name--")).toBe("weird-name");
    expect(toSubdomain("-")).toBe("");
    expect(toSubdomain("!!!")).toBe("");
    expect(toSubdomain("-".repeat(50_000) + "x")).toBe("x");
  });

  it("keeps labels within the 63 character DNS limit", () => {
    expect(toSubdomain("a".repeat(100))).toHaveLength(63);
  });

  it("builds the public address without a port", () => {
    // A tunnel serves on 443, so appending the app's port would break the link.
    expect(buildTunnelUrl("jellyfin", "example.com")).toBe("https://jellyfin.example.com");
  });

  it("has no address until both parts are known", () => {
    expect(buildTunnelUrl("", "example.com")).toBeNull();
    expect(buildTunnelUrl("jellyfin", "")).toBeNull();
  });

  it("prefers a reachable address over localhost for the tunnel origin", () => {
    // A connector on another machine resolves localhost to itself and answers
    // 502, so the origin has to be an address every connector can reach.
    const previous = process.env.HOMEIO_TUNNEL_ORIGIN_HOST;
    delete process.env.HOMEIO_TUNNEL_ORIGIN_HOST;
    try {
      expect(resolveOriginHost()).toBe("192.0.2.10");
    } finally {
      if (previous !== undefined) process.env.HOMEIO_TUNNEL_ORIGIN_HOST = previous;
    }
  });

  it("lets the operator override the origin host", () => {
    const previous = process.env.HOMEIO_TUNNEL_ORIGIN_HOST;
    process.env.HOMEIO_TUNNEL_ORIGIN_HOST = "10.0.0.5";
    try {
      expect(resolveOriginHost()).toBe("10.0.0.5");
    } finally {
      if (previous === undefined) delete process.env.HOMEIO_TUNNEL_ORIGIN_HOST;
      else process.env.HOMEIO_TUNNEL_ORIGIN_HOST = previous;
    }
  });
});
