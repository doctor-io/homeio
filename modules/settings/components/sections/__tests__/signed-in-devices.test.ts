import { describe, expect, it } from "vitest";
import { deviceName, networkOf, seenLabel } from "@/modules/settings/components/sections/users-section";

describe("signed-in devices", () => {
  it("names the browser, and the phone app by its WebView", () => {
    expect(deviceName("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/141.0 Safari/537.36")).toBe("Chrome on macOS");
    expect(deviceName("Mozilla/5.0 (Linux; Android 15; Pixel 8; wv) AppleWebKit/537.36 Chrome/141.0 Mobile Safari/537.36")).toBe("Homeio app, Android");
    expect(deviceName(null)).toBe("Unknown device");
  });

  it("says where an address is", () => {
    expect(networkOf("192.168.1.20")).toBe("192.168.1.20 · home");
    expect(networkOf("::ffff:10.0.0.4")).toBe("10.0.0.4 · home");
    expect(networkOf("100.101.5.7")).toBe("Tailscale");
    expect(networkOf("41.102.3.9")).toBe("41.102.3.9 · internet");
  });

  it("says when a device was last seen", () => {
    const now = new Date("2026-11-01T18:00:00").getTime();
    expect(seenLabel(new Date(now - 60_000).toISOString(), now)).toBe("Active");
    expect(seenLabel(new Date("2026-11-01T08:12:00").toISOString(), now)).toMatch(/^Today /);
    expect(seenLabel(new Date("2026-10-31T09:00:00").toISOString(), now)).toBe("Yesterday");
  });
});
