import { execFileSync } from "node:child_process";
import { createPrivateKey, createPublicKey } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  clientConf,
  corefile,
  generateKeyPair,
  hostsFile,
  nextAddress,
  serverAddress,
  serverConf,
  serverRules,
  validateSettings,
} from "@/lib/server/modules/vpn/config";
import { VPN_DEFAULTS } from "@/lib/shared/contracts/vpn";

describe("keys", () => {
  it("makes raw 32-byte X25519 keys whose public half matches the private one", () => {
    const { privateKey, publicKey } = generateKeyPair();
    expect(Buffer.from(privateKey, "base64")).toHaveLength(32);
    // Rebuild the public key from the private one, as `wg pubkey` would.
    const pkcs8 = Buffer.concat([Buffer.from("302e020100300506032b656e04220420", "hex"), Buffer.from(privateKey, "base64")]);
    const derived = createPublicKey(createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" }))
      .export({ type: "spki", format: "der" })
      .subarray(-32)
      .toString("base64");
    expect(derived).toBe(publicKey);
  });
});

describe("addresses", () => {
  it("gives the server .1 and clients the first free address", () => {
    expect(serverAddress("10.8.0.0/24")).toBe("10.8.0.1");
    expect(nextAddress("10.8.0.0/24", [])).toBe("10.8.0.2");
    expect(nextAddress("10.8.0.0/24", ["10.8.0.2", "10.8.0.4"])).toBe("10.8.0.3");
    expect(nextAddress("10.8.0.0/30", ["10.8.0.2"])).toBeNull();
  });
});

describe("settings", () => {
  it("normalises a subnet to its network address", () => {
    expect(validateSettings({ ...VPN_DEFAULTS, subnet: "10.9.0.7/24" }).subnet).toBe("10.9.0.0/24");
  });

  it("refuses .local, public subnets and clashes with the LAN or Tailscale", () => {
    expect(() => validateSettings({ ...VPN_DEFAULTS, suffix: "local" })).toThrow(/Bonjour/);
    expect(() => validateSettings({ ...VPN_DEFAULTS, subnet: "8.8.8.0/24" })).toThrow(/private/);
    expect(() => validateSettings({ ...VPN_DEFAULTS, subnet: "192.168.1.0/24" }, ["192.168.1.0/24"])).toThrow(/overlaps/);
    expect(() => validateSettings({ ...VPN_DEFAULTS, subnet: "100.100.0.0/24" })).toThrow();
    expect(() => validateSettings({ ...VPN_DEFAULTS, port: 70000 })).toThrow(/port/);
    expect(() => validateSettings({ ...VPN_DEFAULTS, upstream: ["dns.google"] })).toThrow(/DNS server/);
  });
});

describe("files", () => {
  const settings = { ...VPN_DEFAULTS };

  it("writes enabled peers, isolation and NAT into the server config", () => {
    const conf = serverConf({
      settings,
      privateKey: "SERVERKEY",
      peers: [{ publicKey: "PEERPUB", presharedKey: "PSK", address: "10.8.0.2" }],
      redirectPort: null,
    });
    expect(conf).toContain("Address = 10.8.0.1/24");
    expect(conf).toContain("ListenPort = 51820");
    expect(conf).toContain("AllowedIPs = 10.8.0.2/32");
    expect(conf).toContain("-I FORWARD -i homeio0 -o homeio0 -j DROP");
    expect(conf).toContain("PostDown = iptables -t nat -D POSTROUTING -s 10.8.0.0/24 ! -o homeio0 -j MASQUERADE");
    expect(conf).not.toContain("REDIRECT");
  });

  it("puts its rules on under set -e, as wg-quick runs them, when none was there yet", () => {
    const settings = { ...VPN_DEFAULTS, endpoint: "home.example.com" };
    const ups = serverRules(settings, null).map((r) => `(eval ${JSON.stringify(r.up)})`);
    // iptables says no to every -D, as on a first start.
    const fake = `iptables() { case " $* " in *" -D "*) return 1;; *) echo "$*";; esac; }`;
    const out = execFileSync("bash", ["-ec", [fake, ...ups].join("\n")], { encoding: "utf8" });
    expect(out.trim().split("\n")).toHaveLength(ups.length);
  });

  it("lets peers talk when asked, and sends :80 to Homeio on a Docker install", () => {
    const conf = serverConf({ settings: { ...settings, peerToPeer: true }, privateKey: "K", peers: [], redirectPort: 12026 });
    expect(conf).not.toContain("-o homeio0 -j DROP");
    expect(conf).toContain("--dport 80 -j REDIRECT --to-ports 12026");
  });

  it("routes only the homelab on a split tunnel and everything on a full one", () => {
    const base = {
      name: "Phone",
      privateKey: "CLIENTKEY",
      presharedKey: "PSK",
      address: "10.8.0.2",
      settings,
      serverPublicKey: "SERVERPUB",
      endpoint: "203.0.113.7",
      lanSubnets: ["192.168.1.0/24"],
    };
    const split = clientConf({ ...base, tunnel: "split" });
    expect(split).toContain("AllowedIPs = 10.8.0.0/24, 192.168.1.0/24");
    expect(split).toContain("DNS = 10.8.0.1");
    expect(split).toContain("Endpoint = 203.0.113.7:51820");
    expect(clientConf({ ...base, tunnel: "full" })).toContain("AllowedIPs = 0.0.0.0/0, ::/0");
  });

  it("names every app under the suffix, on the server's VPN address", () => {
    expect(hostsFile(["jellyfin", "Home Assistant", "jellyfin"], settings)).toBe(
      "10.8.0.1 jellyfin.home.arpa\n10.8.0.1 home-assistant.home.arpa\n",
    );
    const dns = corefile({ ...settings, upstream: ["1.1.1.1"] }, "/run/homeio/hosts");
    expect(dns).toContain("bind 10.8.0.1");
    expect(dns).toContain("forward . 1.1.1.1");
    expect(corefile(settings, "/h")).toContain("forward . /etc/resolv.conf");
  });
});
