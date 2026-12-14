import { beforeEach, describe, expect, it, vi } from "vitest";

const { relayCall, store, quiet } = vi.hoisted(() => ({
  relayCall: vi.fn(async (): Promise<{ status: number; body: Record<string, unknown> }> => ({ status: 200, body: {} })),
  store: { pushDevicesSecret: null as string | null },
  quiet: { now: false },
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/logging/logger", () => ({ logServerAction: vi.fn() }));
vi.mock("@/lib/server/modules/notifications/quiet-hours", () => ({ quietNow: async () => quiet.now }));
vi.mock("@/lib/server/modules/notifications/server-name", () => ({ serverName: () => "homeio" }));
vi.mock("@/lib/server/modules/remote-access/service", () => ({ accountToken: async () => "tok", readAccount: async () => null, relayCall }));
vi.mock("@/lib/server/modules/system/settings-store", () => ({
  readSetting: async (k: keyof typeof store) => store[k],
  writeSetting: async (k: keyof typeof store, v: never) => void (store[k] = v),
  openSecret: (s: string | null) => s,
  sealSecret: (s: string | null) => s,
}));

import { dispatchPush, readPushStatus, registerDevice } from "@/lib/server/modules/notifications/push";

const alert = { id: "1", title: "Vaultwarden restarted", body: "Back after 12 s.", kind: "error" as const, category: "apps" as const, read: false, createdAt: "" };
const sent = () => JSON.parse((relayCall.mock.calls.at(-1) as unknown as [string, { body: string }])[1].body).messages;

describe("push", () => {
  beforeEach(() => {
    relayCall.mockClear();
    store.pushDevicesSecret = null;
    quiet.now = false;
  });

  it("sends the alert, or only that there is one when the phone hides content", async () => {
    await registerDevice({ token: "a".repeat(30), name: "Pixel 8" });
    await registerDevice({ token: "b".repeat(30), name: "S24", showContent: false });
    await dispatchPush(alert);
    expect(sent()).toEqual([
      { token: "a".repeat(30), title: "Vaultwarden restarted", body: "Back after 12 s.", server: "homeio" },
      { token: "b".repeat(30), title: "New alert on homeio", body: "Open Homeio to see it.", server: "homeio" },
    ]);
  });

  it("re-registering a token updates that phone instead of adding one", async () => {
    await registerDevice({ token: "a".repeat(30), name: "Pixel 8" });
    await registerDevice({ token: "a".repeat(30), name: "Pixel 9" });
    expect((await readPushStatus()).devices.map((d) => d.name)).toEqual(["Pixel 9"]);
  });

  it("holds back in quiet hours and drops phones Firebase says are gone", async () => {
    await registerDevice({ token: "a".repeat(30), name: "Pixel 8" });
    quiet.now = true;
    await dispatchPush(alert);
    expect(relayCall).not.toHaveBeenCalled();
    quiet.now = false;
    relayCall.mockResolvedValueOnce({ status: 200, body: { gone: ["a".repeat(30)] } });
    await dispatchPush(alert);
    expect((await readPushStatus()).devices).toEqual([]);
  });
});
