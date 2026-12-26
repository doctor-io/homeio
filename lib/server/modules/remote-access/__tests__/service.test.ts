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

const { caddyConfig, enableRemoteAccess, forgetRemoteAppAccess, frpcConfig, getRemoteAccessStatus, isRemoteHost, readAccount, remoteGateHosts, setRemoteAccessApps, setRemoteAppAccess, verifyAccountSignIn } = await import(
  "@/lib/server/modules/remote-access/service"
);

describe("homeio.me account", () => {
  beforeEach(() => {
    stored.remoteAccessJson = {};
    stored.remoteAccessAccountSecret = null;
    vi.unstubAllGlobals();
  });

  it("refuses to claim a name before signing in", async () => {
    await expect(enableRemoteAccess("ahmed")).rejects.toMatchObject({ code: "signin_required", status: 401 });
  });

  it("keeps the account token from a verified code and sends it when claiming a name", async () => {
    const account = { email: "a@b.co", status: "trial", plan: null, trialEnds: 1, accessUntil: 1, nameKeptUntil: 2 };
    const calls: { url: string; auth: string | null }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      calls.push({ url, auth: new Headers(init.headers).get("Authorization") });
      if (url.endsWith("/relay/auth/verify")) return Response.json({ token: "t".repeat(64), account });
      if (url.endsWith("/relay/register")) return Response.json({ error: "trial ended" }, { status: 402 });
      return Response.json({}, { status: 404 });
    });
    expect(await verifyAccountSignIn("a@b.co", "123456")).toEqual(account);
    expect(stored.remoteAccessAccountSecret).toBe("t".repeat(64));
    await expect(enableRemoteAccess("ahmed")).rejects.toMatchObject({ code: "trial_ended", status: 402 });
    expect(calls.at(-1)).toEqual({ url: "https://api.homeio.me/relay/register", auth: `Bearer ${"t".repeat(64)}` });
  });

  it("forgets a token the relay no longer knows", async () => {
    stored.remoteAccessAccountSecret = "x".repeat(64);
    vi.stubGlobal("fetch", async () => Response.json({ error: "unknown token" }, { status: 401 }));
    expect(await readAccount(true)).toBeNull();
    expect(stored.remoteAccessAccountSecret).toBeNull();
  });
});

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
    expect([...(await remoteGateHosts("signed-in")).entries()]).toEqual([
      ["immich.ahmed.homeio.me", "immich"],
      ["home-assistant.ahmed.homeio.me", "Home Assistant"],
    ]);
    expect((await remoteGateHosts("anyone")).size).toBe(0);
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

describe("Premium price", () => {
  it("shows the price the relay reads from Stripe, so a new price needs no release", async () => {
    stored.remoteAccessJson = {};
    stored.remoteAccessAccountSecret = null;
    vi.stubGlobal("fetch", async (url: string) =>
      url.endsWith("/relay/prices")
        ? Response.json({ currency: "eur", monthly: { amount: 2.5 }, yearly: { amount: 24 } })
        : Response.json({}, { status: 404 }),
    );
    expect((await getRemoteAccessStatus()).price).toBe("2.50 € a month or 24 € a year");
    vi.unstubAllGlobals();
  });

  it("shows the founder price while seats are left", async () => {
    vi.resetModules(); // the price is kept for an hour
    stored.remoteAccessJson = {};
    stored.remoteAccessAccountSecret = null;
    vi.stubGlobal("fetch", async () =>
      Response.json({ currency: "eur", monthly: { amount: 1.99 }, yearly: { amount: 19 }, founder: { amount: 0.99, left: 100 } }),
    );
    const fresh = await import("@/lib/server/modules/remote-access/service");
    expect((await fresh.getRemoteAccessStatus()).price).toBe("0.99 € a month for life");
    vi.unstubAllGlobals();
  });

  it("shows no figure when the relay does not answer", async () => {
    vi.resetModules();
    stored.remoteAccessJson = {};
    stored.remoteAccessAccountSecret = null;
    vi.stubGlobal("fetch", async () => Response.json({}, { status: 503 }));
    const fresh = await import("@/lib/server/modules/remote-access/service");
    expect((await fresh.getRemoteAccessStatus()).price).toBe("a paid plan");
    vi.unstubAllGlobals();
  });
});

// Last: these calls fill the price cache the tests above start without.
describe("who can open an app from outside", () => {
  it("opens one app to anyone, and puts it back behind the sign-in once closed or uninstalled", async () => {
    stored.remoteAccessJson = { name: "ahmed", apps: ["immich", "Home Assistant"] };
    vi.stubGlobal("fetch", async () => Response.json({}, { status: 503 }));
    await setRemoteAppAccess("immich", "anyone");
    expect([...(await remoteGateHosts("anyone")).values()]).toEqual(["immich"]);
    expect([...(await remoteGateHosts("signed-in")).values()]).toEqual(["Home Assistant"]);

    await setRemoteAccessApps(["Home Assistant"]);
    await setRemoteAccessApps(["Home Assistant", "immich"]);
    expect((await remoteGateHosts("anyone")).size).toBe(0);

    await setRemoteAppAccess("immich", "anyone");
    await forgetRemoteAppAccess("immich");
    expect((await remoteGateHosts("anyone")).size).toBe(0);

    await expect(setRemoteAppAccess("jellyfin", "anyone")).rejects.toMatchObject({ status: 409 });
    vi.unstubAllGlobals();
  });
});
