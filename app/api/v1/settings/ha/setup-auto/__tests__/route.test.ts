import { beforeEach, describe, expect, it, vi } from "vitest";

const { autoSetup, auth } = vi.hoisted(() => ({ autoSetup: vi.fn(), auth: vi.fn() }));
vi.mock("@/lib/server/modules/ha/service", () => ({ runHaAutoSetup: autoSetup }));
vi.mock("@/lib/server/modules/auth/api", () => ({ requireElevatedSession: auth }));
import { POST } from "../route";
import { HaActionError } from "@/lib/server/modules/ha/action-error";

function request(body: unknown) {
  return new Request("http://localhost/api/v1/settings/ha/setup-auto", {
    method: "POST", body: JSON.stringify(body),
  });
}

describe("HA automated setup route (consent recovery)", () => {
  beforeEach(() => { vi.clearAllMocks(); auth.mockResolvedValue({}); });

  it("requires elevation and passes the standby IP/port through", async () => {
    autoSetup.mockResolvedValue({ allowed: true, generation: 2, peerNodeId: "peer" });
    auth.mockResolvedValueOnce({ response: new Response(null, { status: 403 }) });
    expect((await POST(request({ peerHost: "192.168.1.11" }))).status).toBe(403);
    expect(autoSetup).not.toHaveBeenCalled();
    const response = await POST(request({ peerHost: "192.168.1.11", peerPort: 47821 }));
    expect(response.status).toBe(200);
    expect(autoSetup).toHaveBeenCalledWith({ peerHost: "192.168.1.11", peerPort: 47821 });
  });

  it("surfaces plain field errors for a missing standby IP", async () => {
    autoSetup.mockRejectedValue(new HaActionError(
      "The standby did not consent to automated setup when it joined. On the standby, press Allow automated setup, then enter the standby's IP address here.",
      [{ field: "peerHost", message: "Enter the standby's LAN/Tailscale IP address." }],
      409,
    ));
    const response = await POST(request({}));
    expect(response.status).toBe(409);
    const body = await response.json() as {
      error: string; fields: { field: string }[]; operation: string;
    };
    expect(body.error).toMatch(/Allow automated setup/);
    expect(body.fields.map(f => f.field)).toContain("peerHost");
    expect(body.operation).toBe("settings.ha.setup-auto");
  });
});
