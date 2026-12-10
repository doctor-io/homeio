import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/db/drizzle", () => ({ db: {} }));

import { magicPacket, normalizeMac } from "@/lib/server/modules/system/wake-on-lan";

describe("Wake on LAN", () => {
  it("reads a MAC address however it was typed", () => {
    expect(normalizeMac("3C-7C-3F-1A-2B-4D")).toBe("3c:7c:3f:1a:2b:4d");
    expect(normalizeMac(" 3c7c3f1a2b4d ")).toBe("3c:7c:3f:1a:2b:4d");
    expect(normalizeMac("3c:7c:3f:1a:2b")).toBeNull();
    expect(normalizeMac("not a mac")).toBeNull();
  });

  it("builds the packet a network card wakes on", () => {
    const packet = magicPacket("3c:7c:3f:1a:2b:4d");
    expect(packet).toHaveLength(102);
    expect(packet.subarray(0, 6).every((b) => b === 0xff)).toBe(true);
    expect(packet.subarray(6, 12).toString("hex")).toBe("3c7c3f1a2b4d");
    expect(packet.subarray(96).toString("hex")).toBe("3c7c3f1a2b4d");
  });
});
