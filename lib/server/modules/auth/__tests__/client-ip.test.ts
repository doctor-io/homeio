import { describe, expect, it } from "vitest";

import { resolveClientIp } from "../client-ip";

describe("resolveClientIp", () => {
  it("ignores a fake X-Forwarded-For from a direct visitor", () => {
    expect(resolveClientIp({ peer: "203.0.113.7", forwardedFor: "1.2.3.4" })).toBe("203.0.113.7");
    expect(resolveClientIp({ peer: "203.0.113.7", forwardedFor: "127.0.0.1, 10.0.0.1" })).toBe("203.0.113.7");
  });

  it("takes the address appended by local nginx", () => {
    expect(resolveClientIp({ peer: "127.0.0.1", forwardedFor: "203.0.113.7" })).toBe("203.0.113.7");
    // A visitor's fake entry sits to the left of what nginx appended.
    expect(resolveClientIp({ peer: "127.0.0.1", forwardedFor: "1.2.3.4, 203.0.113.7" })).toBe("203.0.113.7");
  });

  it("walks past cloudflared on another LAN host and nginx", () => {
    expect(
      resolveClientIp({
        peer: "127.0.0.1",
        forwardedFor: "1.2.3.4, 198.51.100.20, 192.168.1.50",
        cfConnectingIp: "198.51.100.20",
      }),
    ).toBe("198.51.100.20");
  });

  it("keeps a LAN or Tailscale visitor's own address", () => {
    expect(resolveClientIp({ peer: "192.168.1.23" })).toBe("192.168.1.23");
    expect(resolveClientIp({ peer: "127.0.0.1", forwardedFor: "100.101.102.103" })).toBe("100.101.102.103");
    expect(resolveClientIp({ peer: "fe80::1" })).toBe("fe80::1");
  });

  it("uses cf-connecting-ip only when every hop is local", () => {
    expect(
      resolveClientIp({ peer: "127.0.0.1", forwardedFor: "192.168.1.50", cfConnectingIp: "198.51.100.20" }),
    ).toBe("198.51.100.20");
    expect(resolveClientIp({ peer: "203.0.113.7", cfConnectingIp: "198.51.100.20" })).toBe("203.0.113.7");
    expect(resolveClientIp({ peer: "127.0.0.1", cfConnectingIp: "not an ip" })).toBe("127.0.0.1");
  });

  it("unwraps ::ffff: addresses", () => {
    expect(resolveClientIp({ peer: "::ffff:127.0.0.1", forwardedFor: "::ffff:203.0.113.7" })).toBe("203.0.113.7");
    expect(resolveClientIp({ peer: "::FFFF:203.0.113.7", forwardedFor: "1.2.3.4" })).toBe("203.0.113.7");
  });

  it("drops invalid entries and answers unknown for empty input", () => {
    expect(resolveClientIp({ peer: "127.0.0.1", forwardedFor: "evil, , 203.0.113.7, <script>" })).toBe("203.0.113.7");
    expect(resolveClientIp({})).toBe("unknown");
    expect(resolveClientIp({ peer: undefined, forwardedFor: "", cfConnectingIp: "" })).toBe("unknown");
  });
});
