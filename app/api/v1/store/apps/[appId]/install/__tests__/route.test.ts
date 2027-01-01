import { describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

vi.mock("@/lib/server/modules/store/service", () => ({
  startAppLifecycleAction: vi.fn(),
}));

import { POST } from "@/app/api/v1/store/apps/[appId]/install/route";
import { startAppLifecycleAction } from "@/lib/server/modules/store/service";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { HaRoleError } from "@/lib/server/modules/ha/runtime";

describe("POST /api/v1/store/apps/:appId/install", () => {
  it("returns 401 without a session", async () => {
    vi.mocked(requireApiSession).mockResolvedValueOnce({
      session: null,
      response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const response = await POST(
      new Request("http://localhost", {
        method: "POST",
        body: JSON.stringify({}),
      }),
      {
        params: Promise.resolve({
          appId: "adguard-home",
        }),
      },
    );

    expect(response.status).toBe(401);
    expect(startAppLifecycleAction).not.toHaveBeenCalled();
  });

  it("returns operation id", async () => {
    vi.mocked(startAppLifecycleAction).mockResolvedValueOnce({
      operationId: "00000000-0000-4000-8000-000000000001",
    });

    const response = await POST(
      new Request("http://localhost", {
        method: "POST",
        body: JSON.stringify({
          env: {
            TZ: "UTC",
          },
          webUiPort: 3001,
        }),
      }),
      {
        params: Promise.resolve({
          appId: "adguard-home",
        }),
      },
    );

    const json = (await response.json()) as { operationId: string };

    expect(response.status).toBe(202);
    expect(json.operationId).toBe("00000000-0000-4000-8000-000000000001");
    expect(startAppLifecycleAction).toHaveBeenCalledWith({
      appId: "adguard-home",
      action: "install",
      displayName: undefined,
      env: {
        TZ: "UTC",
      },
      webUiPort: 3001,
      composeSource: undefined,
    });
  });

  it("on the backup computer, says so plainly instead of a generic failure", async () => {
    vi.mocked(startAppLifecycleAction).mockRejectedValueOnce(
      new HaRoleError("standby", { role: "standby", peerHost: "172.28.0.5" }),
    );
    const response = await POST(
      new Request("http://localhost", { method: "POST", body: JSON.stringify({}) }),
      { params: Promise.resolve({ appId: "anythingllm" }) },
    );
    expect(response.status).toBe(409);
    const json = (await response.json()) as { error: string; code: string };
    expect(json.code).toBe("ha_not_primary");
    expect(json.error).toContain("This is the backup computer");
    expect(json.error).toContain("172.28.0.5");
    expect(json.error).not.toContain("Unable to start install operation");
  });
});
