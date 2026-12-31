import { describe, expect, it } from "vitest";
import { isPrivateAddress, parsePrivateEndpoint } from "../private-endpoint";

describe("HA private endpoint validation (LAN + Tailscale)", () => {
  it("accepts LAN, loopback, Docker and Tailscale CGNAT addresses", () => {
    for (const host of [
      "192.168.1.10", "10.0.0.5", "172.16.0.5", "172.28.0.5", "172.31.255.1",
      "127.0.0.1", "127.0.0.2", "100.64.0.1", "100.100.1.2", "100.127.255.254",
      "::1", "fd00::1",
    ]) {
      expect(isPrivateAddress(host), host).toBe(true);
      expect(parsePrivateEndpoint({ host, port: 47821 }).host).toBe(host);
    }
  });

  it("rejects public IPs, hostnames and out-of-range ports", () => {
    for (const host of [
      "8.8.8.8", "1.1.1.1", "172.32.0.1", "100.128.0.1", "169.254.1.1",
      "example.com", "homeio.local", "0.0.0.0", "",
    ]) {
      expect(isPrivateAddress(host), host).toBe(false);
      expect(() => parsePrivateEndpoint({ host, port: 47821 })).toThrow();
    }
    expect(() => parsePrivateEndpoint({ host: "192.168.1.10", port: 80 })).toThrow();
    expect(() => parsePrivateEndpoint({ host: "192.168.1.10", port: 70000 })).toThrow();
  });
});
