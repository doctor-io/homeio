import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireApiSession: vi.fn(),
  requireElevatedSession: vi.fn(),
  startAppLifecycleAction: vi.fn(),
}));

vi.mock("@/lib/server/modules/auth/api", () => ({
  requireApiSession: mocks.requireApiSession,
  requireElevatedSession: mocks.requireElevatedSession,
}));
vi.mock("@/lib/server/modules/store/service", () => ({
  startAppLifecycleAction: mocks.startAppLifecycleAction,
}));

import { POST } from "@/app/api/v1/store/apps/[appId]/uninstall/route";

const call = (removeVolumes: boolean) =>
  POST(
    new Request("http://localhost/api/v1/store/apps/vaultwarden/uninstall", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ removeVolumes }),
    }),
    { params: Promise.resolve({ appId: "vaultwarden" }) },
  );

describe("POST /api/v1/store/apps/[appId]/uninstall", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireApiSession.mockResolvedValue({ session: { userId: "u" }, response: null });
    mocks.requireElevatedSession.mockResolvedValue({
      session: null,
      response: NextResponse.json({ error: "This action needs your password again", code: "elevation_required" }, { status: 403 }),
    });
    mocks.startAppLifecycleAction.mockResolvedValue({ operationId: "op" });
  });

  it("asks for the password again before deleting the app's data", async () => {
    const response = await call(true);
    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe("elevation_required");
    expect(mocks.startAppLifecycleAction).not.toHaveBeenCalled();
  });

  it("keeps a plain uninstall, which leaves the data, behind the normal session", async () => {
    const response = await call(false);
    expect(response.status).toBe(202);
    expect(mocks.requireElevatedSession).not.toHaveBeenCalled();
  });
});
