import { describe, expect, it, vi } from "vitest";

const authenticateSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/server/modules/auth/service", () => ({ authenticateSession }));
vi.mock("@/lib/server/modules/auth/devices", () => ({ touchSession: vi.fn() }));

// test/setup.ts stubs this module for every route test; this one tests the real guard.
vi.unmock("@/lib/server/modules/auth/api");
import { requireApiSession } from "@/lib/server/modules/auth/api";

const request = () => new Request("http://localhost/api/v1/apps", { headers: { cookie: "homeio_session=t" } });

describe("requireApiSession", () => {
  it("answers 423 while the session is behind the lock screen", async () => {
    authenticateSession.mockResolvedValueOnce({ sessionId: "s1", userId: "u1", locked: true });
    const result = await requireApiSession(request());
    expect(result.session).toBeNull();
    expect(result.response?.status).toBe(423);
    expect((await result.response!.json()).code).toBe("session_locked");
  });

  it("lets an unlocked session through", async () => {
    authenticateSession.mockResolvedValueOnce({ sessionId: "s1", userId: "u1", locked: false });
    expect((await requireApiSession(request())).session?.sessionId).toBe("s1");
  });
});
