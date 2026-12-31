import { beforeEach, describe, expect, it, vi } from "vitest";

const { grant, auth } = vi.hoisted(() => ({ grant: vi.fn(), auth: vi.fn() }));
vi.mock("@/lib/server/modules/ha/service", () => ({ grantHaAutoSetupConsent: grant }));
vi.mock("@/lib/server/modules/auth/api", () => ({ requireElevatedSession: auth }));
import { POST } from "../route";
import { HaActionError } from "@/lib/server/modules/ha/action-error";

function request() {
  return new Request("http://localhost/api/v1/settings/ha/setup-consent", {
    method: "POST", body: JSON.stringify({}),
  });
}

describe("HA automated-setup consent route", () => {
  beforeEach(() => { vi.clearAllMocks(); auth.mockResolvedValue({}); });

  it("requires elevation, then grants consent", async () => {
    grant.mockResolvedValue({ status: "consented" });
    auth.mockResolvedValueOnce({ response: new Response(null, { status: 403 }) });
    expect((await POST(request())).status).toBe(403);
    expect(grant).not.toHaveBeenCalled();
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { status: "consented" } });
    expect(grant).toHaveBeenCalledTimes(1);
  });

  it("surfaces the plain reason when there is nothing to consent to", async () => {
    grant.mockRejectedValue(new HaActionError(
      "There is no paired-but-not-admitted join on this node to allow automated setup for. Join the cluster in step 1 first.",
      [], 409,
    ));
    const response = await POST(request());
    expect(response.status).toBe(409);
    const body = await response.json() as { error: string; operation: string };
    expect(body.error).toMatch(/no paired-but-not-admitted join/);
    expect(body.operation).toBe("settings.ha.setup-consent");
  });
});
