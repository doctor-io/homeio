import { createServer } from "node:net";
import type { NetworkInterfaceInfo } from "node:os";
import { describe, expect, it } from "vitest";
import {
  classifyPrivateIpv4, discoverHaPeers, HA_DISCOVERY_PORT, lanScanTargets,
  localAddresses, parseTailscaleStatus, preferredLocalHost, probeTcp,
  type HaLocalAddress, type NetworkInterfacesFn,
} from "../discovery";

const iface = (address: string, over: Partial<NetworkInterfaceInfo> = {}): NetworkInterfaceInfo => ({
  address, netmask: "255.255.255.0", family: "IPv4", mac: "00:00:00:00:00:00",
  internal: false, cidr: `${address}/24`, ...over,
});

const interfaces = (table: Record<string, NetworkInterfaceInfo[]>): NetworkInterfacesFn =>
  () => table;

describe("classifyPrivateIpv4", () => {
  it("classifies RFC1918 as LAN and 100.64/10 as Tailscale", () => {
    for (const host of ["10.0.0.5", "172.16.0.5", "172.31.255.5", "192.168.1.10"]) {
      expect(classifyPrivateIpv4(host)).toBe("lan");
    }
    for (const host of ["100.64.0.1", "100.100.1.2", "100.127.255.254"]) {
      expect(classifyPrivateIpv4(host)).toBe("tailscale");
    }
  });

  it("rejects loopback, link-local, public, CGNAT-adjacent and non-IPv4", () => {
    for (const host of [
      "127.0.0.1", "169.254.1.1", "8.8.8.8", "172.15.0.1", "172.32.0.1",
      "100.63.0.1", "100.128.0.1", "192.169.0.1", "::1", "fd00::1",
      "example.com", "", "192.168.1",
    ]) {
      expect(classifyPrivateIpv4(host)).toBeNull();
    }
  });
});

describe("localAddresses", () => {
  it("keeps private IPv4 only, dedupes, LAN first", () => {
    const addresses = localAddresses(interfaces({
      lo: [iface("127.0.0.1", { internal: true })],
      eth0: [iface("192.168.1.10"), iface("8.8.8.8"), iface("169.254.9.9")],
      tailscale0: [iface("100.101.2.3")],
      wlan0: [iface("192.168.1.10"), iface("10.0.0.7")],
      eth1: [iface("fd00::5", { family: "IPv6" })],
    }));
    expect(addresses).toEqual([
      { host: "10.0.0.7", source: "lan", interface: "wlan0" },
      { host: "192.168.1.10", source: "lan", interface: "eth0" },
      { host: "100.101.2.3", source: "tailscale", interface: "tailscale0" },
    ]);
  });

  it("returns [] when enumeration fails or nothing is private", () => {
    expect(localAddresses(() => { throw new Error("nope"); })).toEqual([]);
    expect(localAddresses(interfaces({ eth0: [iface("203.0.113.4")] }))).toEqual([]);
  });

  it("preferredLocalHost picks LAN over Tailscale, else undefined", () => {
    const tsOnly: HaLocalAddress[] = [{ host: "100.64.0.9", source: "tailscale", interface: "tailscale0" }];
    expect(preferredLocalHost(tsOnly)).toBe("100.64.0.9");
    expect(preferredLocalHost([
      ...tsOnly, { host: "192.168.0.2", source: "lan", interface: "eth0" },
    ])).toBe("192.168.0.2");
    expect(preferredLocalHost([])).toBeUndefined();
  });
});

describe("parseTailscaleStatus", () => {
  const status = {
    Self: { HostName: "self", Online: true, TailscaleIPs: ["100.64.0.1", "fd7a::1"] },
    Peer: {
      "nodekey:a": { HostName: "standby", Online: true, TailscaleIPs: ["100.64.0.2", "fd7a::2"] },
      "nodekey:b": { HostName: "offline-box", Online: false, TailscaleIPs: ["100.64.0.3"] },
      "nodekey:c": { DNSName: "nas.tail1234.ts.net.", Online: true, TailscaleIPs: ["100.64.0.4"] },
      "nodekey:d": { Online: true, TailscaleIPs: ["100.64.0.1", "192.168.1.50"] },
      "nodekey:e": { HostName: "broken", Online: true, TailscaleIPs: "100.64.0.5" },
    },
  };

  it("keeps online peers' Tailscale IPv4s with labels, excluding self", () => {
    expect(parseTailscaleStatus(status)).toEqual([
      { host: "100.64.0.2", label: "standby" },
      { host: "100.64.0.4", label: "nas.tail1234.ts.net" },
    ]);
  });

  it("yields [] for malformed input", () => {
    for (const bad of [null, undefined, "x", 42, {}, { Peer: [] }, { Peer: { a: null } }]) {
      expect(parseTailscaleStatus(bad)).toEqual([]);
    }
  });
});

describe("lanScanTargets", () => {
  it("scans the /24 excluding self, network and broadcast", () => {
    const targets = lanScanTargets([
      { host: "192.168.1.10", source: "lan", interface: "eth0" },
      { host: "100.64.0.1", source: "tailscale", interface: "tailscale0" },
    ]);
    expect(targets).toHaveLength(253);
    expect(targets).toContain("192.168.1.1");
    expect(targets).toContain("192.168.1.254");
    expect(targets).not.toContain("192.168.1.10");
    expect(targets).not.toContain("192.168.1.0");
    expect(targets).not.toContain("192.168.1.255");
    expect(targets.some(t => t.startsWith("100."))).toBe(false);
  });

  it("dedupes overlapping subnets, excludes all own addresses, caps subnets", () => {
    const addresses: HaLocalAddress[] = [
      { host: "192.168.1.10", source: "lan", interface: "eth0" },
      { host: "192.168.1.11", source: "lan", interface: "wlan0" },
      { host: "10.0.0.2", source: "lan", interface: "eth1" },
      { host: "10.0.1.2", source: "lan", interface: "eth2" },
      { host: "10.0.2.2", source: "lan", interface: "eth3" },
      { host: "10.0.3.2", source: "lan", interface: "eth4" },
    ];
    const targets = lanScanTargets(addresses);
    expect(new Set(targets).size).toBe(targets.length);
    expect(targets).not.toContain("192.168.1.11");
    expect(targets.some(t => t.startsWith("10.0.3."))).toBe(false); // 5th subnet capped
    expect(lanScanTargets([])).toEqual([]);
  });
});

describe("discoverHaPeers", () => {
  const own = interfaces({
    eth0: [iface("192.168.1.10")],
    tailscale0: [iface("100.64.0.1")],
  });
  const tailscaleStatus = {
    Self: { TailscaleIPs: ["100.64.0.1"] },
    Peer: {
      a: { HostName: "standby", Online: true, TailscaleIPs: ["100.64.0.2"] },
      b: { HostName: "phone", Online: true, TailscaleIPs: ["100.64.0.3"] },
    },
  };

  it("returns only hosts with the HA port open, LAN first, self excluded", async () => {
    const open = new Set(["192.168.1.20", "192.168.1.10", "100.64.0.2"]);
    const probed: { host: string; port: number; timeoutMs: number }[] = [];
    const result = await discoverHaPeers({
      interfaces: own,
      runTailscale: async () => tailscaleStatus,
      probe: async (host, port, timeoutMs) => {
        probed.push({ host, port, timeoutMs });
        return open.has(host);
      },
    });
    expect(result.localAddresses.map(a => a.host)).toEqual(["192.168.1.10", "100.64.0.1"]);
    expect(result.candidates).toEqual([
      { host: "192.168.1.20", port: HA_DISCOVERY_PORT, source: "lan" },
      { host: "100.64.0.2", port: HA_DISCOVERY_PORT, source: "tailscale", label: "standby" },
    ]);
    // Self is never probed; every probe uses the HA port and 300ms timeout.
    expect(probed.some(p => p.host === "192.168.1.10" || p.host === "100.64.0.1")).toBe(false);
    expect(probed.every(p => p.port === 47821 && p.timeoutMs === 300)).toBe(true);
    expect(probed).toHaveLength(253 + 2);
  });

  it("still scans LAN when tailscale is missing/failing", async () => {
    for (const runTailscale of [
      async () => null,
      async () => { throw new Error("ENOENT"); },
    ]) {
      const result = await discoverHaPeers({
        interfaces: own,
        runTailscale,
        probe: async host => host === "192.168.1.99",
      });
      expect(result.candidates).toEqual([
        { host: "192.168.1.99", port: HA_DISCOVERY_PORT, source: "lan" },
      ]);
    }
  });

  it("bounds probe concurrency and survives probe rejections", async () => {
    let inFlight = 0;
    let peak = 0;
    const result = await discoverHaPeers({
      interfaces: own,
      runTailscale: async () => null,
      concurrency: 8,
      probe: async host => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await new Promise(r => setTimeout(r, 1));
        inFlight--;
        if (host === "192.168.1.50") throw new Error("boom");
        return host === "192.168.1.51";
      },
    });
    expect(peak).toBeLessThanOrEqual(8);
    expect(peak).toBeGreaterThan(1);
    expect(result.candidates.map(c => c.host)).toEqual(["192.168.1.51"]);
  });

  it("no private addresses and no tailscale means no scan at all", async () => {
    let probes = 0;
    const result = await discoverHaPeers({
      interfaces: interfaces({ eth0: [iface("203.0.113.4")] }),
      runTailscale: async () => null,
      probe: async () => { probes++; return true; },
    });
    expect(result).toEqual({ localAddresses: [], candidates: [] });
    expect(probes).toBe(0);
  });
});

describe("probeTcp", () => {
  it("true for a listening port, false for a closed one", async () => {
    const server = createServer(socket => socket.destroy());
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    try {
      await expect(probeTcp("127.0.0.1", port, 1_000)).resolves.toBe(true);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
    await expect(probeTcp("127.0.0.1", port, 1_000)).resolves.toBe(false);
  });
});
