import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { checkFixedAddress } from "@/lib/server/modules/network/fixed-address";

describe("fixed address check", () => {
  it("accepts a sane address and uses the router as DNS by default", () => {
    expect(checkFixedAddress({ address: "192.168.1.43", prefix: 24, gateway: "192.168.1.254" })).toEqual({ address: "192.168.1.43", prefix: 24, gateway: "192.168.1.254", dns: ["192.168.1.254"] });
  });

  it("refuses what would cut the server off", () => {
    expect(() => checkFixedAddress({ address: "192.168.2.43", prefix: 24, gateway: "192.168.1.254" })).toThrow("same network");
    expect(() => checkFixedAddress({ address: "192.168.1.255", prefix: 24, gateway: "192.168.1.254" })).toThrow("reserved");
    expect(() => checkFixedAddress({ address: "192.168.1.254", prefix: 24, gateway: "192.168.1.254" })).toThrow("router's");
    expect(() => checkFixedAddress({ address: "192.168.01.4", prefix: 24, gateway: "192.168.1.254" })).toThrow("looks like");
    expect(() => checkFixedAddress({ address: "10.0.0.5", prefix: 31, gateway: "10.0.0.4" })).toThrow("/30");
    expect(() => checkFixedAddress({ address: "192.168.1.43", gateway: "192.168.1.254", dns: ["dns.google"] })).toThrow("DNS");
  });
});
