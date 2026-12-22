import { beforeEach, describe, expect, it, vi } from "vitest";

const stored: Record<string, unknown> = {};
vi.mock("@/lib/server/modules/system/settings-store", () => ({
  readSetting: async (key: string) => stored[key],
  writeSetting: async (key: string, value: unknown) => void (stored[key] = structuredClone(value)),
  // Sealing is reversible but visible, so a test can tell a sealed key from a plain one.
  openSecret: (v: string | null) => (v?.startsWith("sealed:") ? v.slice(7) : null),
  sealSecret: (v: string | null) => (v ? `sealed:${v}` : null),
}));

let stacks: { appId: string; status: string; webUiPort: number | null; displayName: string | null; templateName: string }[] = [];
vi.mock("@/lib/server/modules/apps/stacks-repository", () => ({ listInstalledStacksFromDb: async () => stacks }));
vi.mock("@/lib/server/modules/integrations/app-gate", () => ({ clearAppGateCache: () => undefined }));
vi.mock("@/lib/server/modules/integrations/cloudflare-tunnel-exposure", () => ({ resolveHomeioOriginPort: () => 80 }));
vi.mock("@/lib/server/modules/network/overview-service", () => ({
  getNetworkOverview: async () => ({ inContainer: false, interfaces: [{ up: true, ip4: "192.168.1.38/24", kind: "wired" }] }),
}));

/** A fake Docker: records every call, keeps one container, answers exec with `execOut`. */
type Call = { path: string; method: string; body?: Record<string, unknown> };
const calls: Call[] = [];
let container: { running: boolean; labels: Record<string, string> } | null = null;
let execOut = "";
let failStart = false;
let crashLoop = false;
let imageMissing = false;
vi.mock("@/lib/server/modules/docker/engine", () => ({
  dockerFailed: (r: { statusCode: number }) => r.statusCode >= 400,
  dockerCall: async (path: string, options: { method?: string; body?: Record<string, unknown> } = {}) => {
    const method = options.method ?? "GET";
    calls.push({ path, method, body: options.body });
    if (path.startsWith("/containers/create")) {
      container = { running: !failStart, labels: (options.body?.Labels as Record<string, string>) ?? {} };
      return { statusCode: 201, body: "{}" };
    }
    if (path.endsWith("/json") && path.startsWith("/containers/")) {
      return container
        ? { statusCode: 200, body: JSON.stringify({ RestartCount: crashLoop ? 3 : 0, State: { Running: container.running, Restarting: crashLoop }, Config: { Labels: container.labels } }) }
        : { statusCode: 404, body: "" };
    }
    if (path.startsWith("/images/") && path.endsWith("/json")) return { statusCode: imageMissing ? 404 : 200, body: "{}" };
    if (method === "DELETE") {
      container = null;
      return { statusCode: 204, body: "" };
    }
    if (path.includes("/logs")) return { statusCode: 200, body: "RTNETLINK answers: Operation not supported" };
    if (path.endsWith("/exec")) return { statusCode: 201, body: JSON.stringify({ Id: "x" }) };
    if (path.startsWith("/exec/")) return { statusCode: 200, body: execOut };
    return { statusCode: 200, body: "" };
  },
}));
vi.mock("@/lib/server/logging/logger", () => ({ logServerAction: () => undefined }));

vi.useFakeTimers({ toFake: ["setTimeout"] });
const vpn = await import("@/lib/server/modules/vpn/service");

/** Runs a service call while letting its 2.5 s start-up wait pass. */
async function settle<T>(promise: Promise<T>) {
  await vi.runAllTimersAsync();
  return promise;
}

const createdEnv = () => {
  const create = calls.filter((c) => c.path.startsWith("/containers/create")).at(-1);
  return Object.fromEntries(((create?.body?.Env as string[]) ?? []).map((e) => [e.slice(0, e.indexOf("=")), e.slice(e.indexOf("=") + 1)]));
};

beforeEach(() => {
  for (const key of Object.keys(stored)) delete stored[key];
  calls.length = 0;
  container = null;
  execOut = "";
  failStart = false;
  crashLoop = false;
  imageMissing = false;
  stacks = [{ appId: "jellyfin", status: "installed", webUiPort: 8096, displayName: "Jellyfin", templateName: "jellyfin" }];
  vi.stubGlobal("fetch", async () => new Response("203.0.113.7"));
});

describe("peers", () => {
  it("adds, renames, disables and deletes a device, rebuilding only when the server config changes", async () => {
    await settle(vpn.enableVpn());
    const phone = await settle(vpn.addVpnPeer({ name: "Phone", tunnel: "split" }));
    expect(phone).toMatchObject({ name: "Phone", address: "10.8.0.2", tunnel: "split", disabled: false });
    expect(createdEnv().HOMEIO_WG).toContain(`PublicKey = ${phone.publicKey}`);

    const laptop = await settle(vpn.addVpnPeer({ name: "Laptop", tunnel: "full" }));
    expect(laptop.address).toBe("10.8.0.3");
    await expect(vpn.addVpnPeer({ name: "phone" })).rejects.toThrow(/already has this name/);

    const creates = () => calls.filter((c) => c.path.startsWith("/containers/create")).length;
    const before = creates();
    expect((await vpn.updateVpnPeer(phone.id, { name: "Pixel" })).name).toBe("Pixel");
    expect(creates()).toBe(before);

    await settle(vpn.updateVpnPeer(phone.id, { disabled: true }));
    expect(creates()).toBe(before + 1);
    expect(createdEnv().HOMEIO_WG).not.toContain(phone.publicKey);

    await settle(vpn.deleteVpnPeer(laptop.id));
    expect(createdEnv().HOMEIO_WG).not.toContain(laptop.publicKey);
    expect((await vpn.getVpnStatus()).peers.map((p) => p.name)).toEqual(["Pixel"]);
    await expect(vpn.deleteVpnPeer("nope")).rejects.toMatchObject({ statusCode: 404 });
  });

  it("stores every private key sealed and never returns one from the API", async () => {
    await settle(vpn.enableVpn());
    const phone = await settle(vpn.addVpnPeer({ name: "Phone" }));
    const raw = JSON.stringify(stored.vpnJson);
    const { conf } = await vpn.vpnPeerConfig(phone.id);
    const privateKey = conf.match(/PrivateKey = (\S+)/)![1]!;
    expect(raw).toContain(`sealed:${privateKey}`);
    expect(raw.replaceAll(`sealed:${privateKey}`, "")).not.toContain(privateKey);
    const status = JSON.stringify(await vpn.getVpnStatus());
    expect(status).not.toContain(privateKey);
    expect(status).not.toContain("sealed:");
    expect(conf).toContain("Endpoint = 203.0.113.7:51820");
    expect(conf).toContain("DNS = 10.8.0.1");
  });
});

describe("starting", () => {
  it("says so when the container keeps crashing, at the start and later", async () => {
    crashLoop = true;
    const failed = expect(vpn.enableVpn()).rejects.toMatchObject({ code: "vpn_failed" });
    await vi.runAllTimersAsync();
    await failed;

    crashLoop = false;
    await settle(vpn.enableVpn());
    crashLoop = true;
    expect(await vpn.getVpnStatus()).toMatchObject({ enabled: true, running: false, error: expect.any(String) });
  });

  it("stops the container cleanly before removing it, so the tunnel closes with it", async () => {
    await settle(vpn.enableVpn());
    calls.length = 0;
    await vpn.disableVpn();
    const changes = calls.filter((c) => c.method !== "GET").map((c) => c.path);
    expect(changes).toEqual(["/containers/homeio-vpn/stop?t=10", "/containers/homeio-vpn?force=true"]);
  });

  it("downloads the image only when it is missing", async () => {
    const pulls = () => calls.filter((c) => c.path.startsWith("/images/create")).length;
    await settle(vpn.enableVpn());
    expect(pulls()).toBe(0);
    imageMissing = true;
    await settle(vpn.enableVpn());
    expect(pulls()).toBe(1);
  });
});

describe("app names", () => {
  it("starts with a record per app and rewrites the hosts file live after an install", async () => {
    await settle(vpn.enableVpn());
    expect(createdEnv().HOMEIO_HOSTS).toBe("10.8.0.1 jellyfin.home.arpa\n");
    expect([...(await vpn.vpnGateHosts()).entries()]).toEqual([["jellyfin.home.arpa", "jellyfin"]]);

    stacks.push({ appId: "nextcloud", status: "installed", webUiPort: 8080, displayName: null, templateName: "nextcloud" });
    calls.length = 0;
    await vpn.syncVpnHosts();
    const exec = calls.find((c) => c.path.endsWith("/exec"));
    expect((exec?.body?.Cmd as string[]).at(-1)).toBe("10.8.0.1 jellyfin.home.arpa\n10.8.0.1 nextcloud.home.arpa\n");
  });

  it("does nothing while the VPN is off", async () => {
    await vpn.syncVpnHosts();
    expect(calls).toHaveLength(0);
    expect((await vpn.vpnGateHosts()).size).toBe(0);
  });

  it("forwards other names to a Pi-hole this server runs", async () => {
    stacks.push({ appId: "pi-hole", status: "installed", webUiPort: 8053, displayName: null, templateName: "pi-hole" });
    await settle(vpn.enableVpn());
    expect(createdEnv().HOMEIO_COREFILE).toContain("forward . 127.0.0.1");
  });
});

describe("failures and boot", () => {
  it("explains a missing kernel module and leaves the VPN off", async () => {
    failStart = true;
    await expect(settle(vpn.enableVpn())).rejects.toMatchObject({ code: "vpn_failed", message: expect.stringMatching(/kernel has no WireGuard/) });
    expect((stored.vpnJson as { enabled?: boolean }).enabled).toBe(false);
    expect(container).toBeNull();
    expect(vpn.explainFailure("RTNETLINK answers: Operation not permitted")).toMatch(/NET_ADMIN/);
  });

  it("rebuilds at boot only when the generated config changed", async () => {
    await settle(vpn.enableVpn());
    const creates = () => calls.filter((c) => c.path.startsWith("/containers/create")).length;
    const before = creates();
    await settle(vpn.ensureVpn());
    expect(creates()).toBe(before);
    container!.labels["io.homeio.vpn-config"] = "old";
    await settle(vpn.ensureVpn());
    expect(creates()).toBe(before + 1);
  });
});
