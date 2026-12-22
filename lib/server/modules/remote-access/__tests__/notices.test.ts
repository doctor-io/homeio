import { beforeEach, describe, expect, it, vi } from "vitest";

const stored: Record<string, unknown> = {};
const sent: { title: string; body: string }[] = [];
const removed: string[] = [];
vi.mock("@/lib/server/modules/system/settings-store", () => ({
  readSetting: async (key: string) => stored[key],
  writeSetting: async (key: string, value: unknown) => void (stored[key] = value),
  openSecret: (v: unknown) => v,
  sealSecret: (v: unknown) => v,
}));
vi.mock("@/lib/server/modules/apps/stacks-repository", () => ({
  listInstalledStacksFromDb: async () => [{ appId: "immich", status: "installed", webUiPort: 2283, displayName: "Immich" }],
}));
vi.mock("@/lib/server/modules/integrations/app-gate", () => ({ clearAppGateCache: () => undefined }));
vi.mock("@/lib/server/modules/notifications/service", () => ({ createNotification: async (n: { title: string; body: string }) => void sent.push(n) }));
vi.mock("@/lib/server/modules/docker/engine", () => ({
  dockerCall: async (path: string, init: { method?: string } = {}) => {
    if (init.method === "DELETE") removed.push(path);
    return { statusCode: init.method ? 200 : 404, body: "{}" };
  },
}));

const { accountNotice, checkRemoteAccess } = await import("@/lib/server/modules/remote-access/notices");
const { enableRemoteAccess, getRemoteAccessStatus, setRemoteAccessApps } = await import("@/lib/server/modules/remote-access/service");

const DAY = 86_400_000;
const at = (month: number, day: number, hour = 12) => new Date(2026, month - 1, day, hour).getTime();
const end = at(12, 27);
const trial = { email: "a@b.co", status: "trial" as const, plan: null, trialEnds: end, accessUntil: end, nameKeptUntil: end + 30 * DAY };
const expired = { ...trial, status: "expired" as const };
const notice = (account: Parameters<typeof accountNotice>[0], now: number) => accountNotice(account, "ahmed.homeio.me", now);

describe("accountNotice", () => {
  it("speaks up 7 days before, the day before, and on the last day", () => {
    expect(notice(trial, at(12, 19))).toBeNull();
    expect(notice(trial, at(12, 20, 1))).toMatchObject({ title: "Your trial ends in 7 days", body: "On 27 December, ahmed.homeio.me stops opening from outside. Nothing is charged." });
    expect(notice(trial, at(12, 24))?.key).toBe(notice(trial, at(12, 20))?.key);
    expect(notice(trial, at(12, 26, 23))).toMatchObject({ title: "Your trial ends tomorrow", body: "After that, ahmed.homeio.me only opens at home." });
    expect(notice(trial, at(12, 27, 8))?.key).toBe(notice(trial, at(12, 26))?.key);
  });

  it("says it is paused, then that the address goes", () => {
    expect(notice(expired, end + 60_000)).toMatchObject({ title: "Remote access is paused", body: "Your trial has ended. ahmed.homeio.me is kept for you until 26 January." });
    expect(notice({ ...expired, plan: "monthly" }, end + 60_000)?.body).toContain("Your Premium plan has ended.");
    expect(notice(expired, end + 23 * DAY)).toMatchObject({ title: "Your address is released in 7 days", body: "After 26 January, someone else can take ahmed.homeio.me." });
    expect(notice(expired, end + 31 * DAY)).toBeNull();
  });

  it("stays quiet for a paid plan and for an account paused by the relay's admin", () => {
    expect(notice({ ...trial, status: "active", plan: "yearly" }, at(12, 26))).toBeNull();
    expect(notice(expired, at(12, 20))).toBeNull();
  });
});

describe("the account behind this server", () => {
  let account: Record<string, unknown>;
  let me: number;
  let clock = at(12, 28);
  beforeEach(() => {
    vi.useRealTimers();
    // Past the caches of the test before.
    vi.useFakeTimers({ toFake: ["Date"], now: (clock += DAY) });
    sent.length = 0;
    removed.length = 0;
    stored.remoteAccessJson = { name: "ahmed", apps: ["immich"] };
    stored.remoteAccessTokenSecret = "relay-token";
    stored.remoteAccessAccountSecret = "account-token";
    const until = Date.now() - DAY;
    account = { ...expired, trialEnds: until, accessUntil: until, nameKeptUntil: until + 30 * DAY, names: [{ name: "ahmed" }] };
    me = 200;
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.endsWith("/relay/account")) return Response.json(account);
      if (url.endsWith("/relay/me")) return Response.json({ relay: { addr: "1.2.3.4", port: 7000, token: "x" } }, { status: me });
      if (url.endsWith("/relay/register")) return Response.json({ token: "new-token" }, { status: 201 });
      return Response.json({}, { status: 404 });
    });
  });

  it("sends each notice once, even when the apps change in between", async () => {
    await checkRemoteAccess();
    await setRemoteAccessApps([]);
    await checkRemoteAccess();
    expect(sent.map((n) => n.title)).toEqual(["Remote access is paused"]);
  });

  it("lets go of an address the relay released, and opens the same apps at the next one", async () => {
    account = { ...account, nameKeptUntil: Date.now() - 1000, names: [] };
    me = 401;
    const status = await getRemoteAccessStatus();
    expect(status).toMatchObject({ enabled: false, released: { name: "ahmed", domain: "ahmed.homeio.me", at: account.nameKeptUntil, apps: ["Immich"] } });
    expect(removed.join()).toMatch(/frpc.*caddy/);
    expect(sent).toEqual([]);

    me = 200;
    await enableRemoteAccess("ahmed");
    expect(stored.remoteAccessJson).toEqual({ name: "ahmed", apps: ["immich"] });
  });

  it("keeps the address when the relay fails, whatever the account says", async () => {
    account = { ...account, names: [] };
    for (me of [500, 502, 200]) {
      vi.setSystemTime(Date.now() + 120_000);
      expect((await getRemoteAccessStatus()).enabled).toBe(true);
    }
    expect(stored.remoteAccessTokenSecret).toBe("relay-token");
  });
});
