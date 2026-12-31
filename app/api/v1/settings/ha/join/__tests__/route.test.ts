import { beforeEach, describe, expect, it, vi } from "vitest";

const { claim, status, auth } = vi.hoisted(() => ({
  claim: vi.fn(), status: vi.fn(), auth: vi.fn(),
}));
vi.mock("@/lib/server/modules/ha/service", () => ({ claimHaJoinCode: claim }));
vi.mock("@/lib/server/modules/ha/runtime", () => ({ getHaStatus: status }));
vi.mock("@/lib/server/modules/auth/api", () => ({ requireElevatedSession: auth }));
import { POST } from "../route";

describe("HA join route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.mockResolvedValue({});
  });

  it("reports the durable claim independently of the status reader", async () => {
    claim.mockResolvedValue({ status: "claimed" });
    status.mockRejectedValue(new Error("status unavailable"));
    const response = await POST(new Request("http://localhost/api/v1/settings/ha/join", {
      method: "POST", body: JSON.stringify({ code: "test-input" }),
    }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { status: "claimed" } });
    expect(status).not.toHaveBeenCalled();
  });

  it("does not claim without elevation", async () => {
    auth.mockResolvedValue({ response: new Response(null, { status: 403 }) });
    const response = await POST(new Request("http://localhost/api/v1/settings/ha/join", {
      method: "POST", body: JSON.stringify({ code: "test-input" }),
    }));
    expect(response.status).toBe(403);
    expect(claim).not.toHaveBeenCalled();
  });
});
