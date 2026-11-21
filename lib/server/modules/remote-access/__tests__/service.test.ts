import { beforeEach, describe, expect, it, vi } from "vitest";

const stored: Record<string, unknown> = {};
vi.mock("@/lib/server/modules/system/settings-store", () => ({
  readSetting: async (key: string) => stored[key],
  writeSetting: async (key: string, value: unknown) => void (stored[key] = value),
  openSecret: (v: unknown) => v,
  sealSecret: (v: unknown) => v,
}));
vi.mock("@/lib/server/modules/apps/stacks-repository", () => ({ listInstalledStacksFromDb: async () => [] }));
vi.mock("@/lib/server/modules/integrations/app-gate", () => ({ clearAppGateCache: () => undefined }));

const { caddyConfig, frpcConfig, isRemoteHost, remoteGateHosts } = await import("@/lib/server/modules/remote-access/service");

describe("remote access", () => {
  beforeEach(() => {
    stored.remoteAccessJson = { name: "ahmed", apps: ["immich", "Home Assistant"] };
  });

  it("lets Caddy get certificates only for our name and the apps opened from outside", async () => {
    expect(await isRemoteHost("ahmed.homeio.me")).toBe(true);
    expect(await isRemoteHost("IMMICH.ahmed.homeio.me")).toBe(true);
    expect(await isRemoteHost("home-assistant.ahmed.homeio.me")).toBe(true);
    expect(await isRemoteHost("jellyfin.ahmed.homeio.me")).toBe(false);
    expect(await isRemoteHost("bob.homeio.me")).toBe(false);
    expect(await isRemoteHost("evil.com")).toBe(false);
    stored.remoteAccessJson = {};
    expect(await isRemoteHost("ahmed.homeio.me")).toBe(false);
  });

  it("gates each app opened from outside by its host", async () => {
    expect([...(await remoteGateHosts()).entries()]).toEqual([
      ["immich.ahmed.homeio.me", "immich"],
      ["home-assistant.ahmed.homeio.me", "Home Assistant"],
    ]);
  });

  it("writes a tunnel that only claims our own domains and sends the real IP", () => {
    const conf = frpcConfig("ahmed", "a".repeat(64), { addr: "1.2.3.4", port: 7000, token: "shared" });
    expect(conf).toContain('user = "ahmed"');
    expect(conf).toContain('customDomains = ["ahmed.homeio.me", "*.ahmed.homeio.me"]');
    expect(conf).toContain('transport.proxyProtocolVersion = "v2"');
    const caddy = caddyConfig("http://192.168.1.43:80");
    expect(caddy).toContain("ask http://192.168.1.43:80/api/public/remote-access/ask");
    expect(caddy).toContain("allow 127.0.0.1/32");
  });
});

describe("defaultGateway", () => {
  it("reads the gateway out of /proc/net/route", async () => {
    const { defaultGateway } = await import("@/lib/server/modules/integrations/cloudflare-tunnel-exposure");
    const table = "Iface\tDestination\tGateway \tFlags\neth0\t00000000\t016BA8C0\t0003\neth0\t006BA8C0\t00000000\t0001\n";
    expect(defaultGateway(table)).toBe("192.168.107.1");
    expect(defaultGateway("Iface\tDestination\tGateway\neth0\t006BA8C0\t00000000\n")).toBeNull();
  });
});
