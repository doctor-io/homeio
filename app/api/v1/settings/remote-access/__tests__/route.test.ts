import { afterEach, describe, expect, it, vi } from "vitest";

const { env, session } = vi.hoisted(() => ({
  env: { DEMO_MODE: true },
  session: { response: null as Response | null },
}));
vi.mock("@/lib/server/env", () => ({ serverEnv: env }));
vi.mock("@/lib/server/modules/auth/api", () => ({ requireApiSession: async () => session }));
vi.mock("@/lib/server/modules/remote-access/service", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getRemoteAccessStatus: async () => ({ enabled: false }),
}));

import { GET } from "@/app/api/v1/settings/remote-access/route";

describe("GET /api/v1/settings/remote-access in demo mode", () => {
  afterEach(() => {
    session.response = null;
  });

  it("asks for a session before saying anything", async () => {
    session.response = new Response(null, { status: 401 });
    expect((await GET(new Request("http://localhost"))).status).toBe(401);
  });

  it("refuses once signed in", async () => {
    const response = await GET(new Request("http://localhost"));
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "demo" });
  });
});
