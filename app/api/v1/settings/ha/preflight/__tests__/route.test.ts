import { beforeEach, expect, it, vi } from "vitest";

const { auth, start, exchange, status } = vi.hoisted(() => ({
  auth: vi.fn(), start: vi.fn(), exchange: vi.fn(), status: vi.fn(),
}));
vi.mock("@/lib/server/modules/auth/api", () => ({ requireElevatedSession: auth }));
vi.mock("@/lib/server/modules/ha/admission-preflight-service", () => ({
  startHaAdmissionPreflight: start, runHaAdmissionPreflight: exchange, getHaAdmissionPreflight: status,
}));
import { POST } from "../route";

const request = (action: string) => new Request("http://localhost/api/v1/settings/ha/preflight", {
  method: "POST", body: JSON.stringify({ action }),
});
beforeEach(() => { vi.clearAllMocks(); auth.mockResolvedValue({}); });

it("requires elevation before opening a preflight listener", async () => {
  auth.mockResolvedValue({ response: new Response(null, { status: 403 }) });
  expect((await POST(request("start"))).status).toBe(403);
  expect(start).not.toHaveBeenCalled();
});
it("reports a blocked compatibility result without approving membership", async () => {
  exchange.mockResolvedValue({ allowed: false });
  const response = await POST(request("exchange"));
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({ data: { allowed: false } });
});
it("rejects unsupported operations", async () => {
  expect((await POST(request("approve"))).status).toBe(400);
  expect(start).not.toHaveBeenCalled();
  expect(exchange).not.toHaveBeenCalled();
  expect(status).not.toHaveBeenCalled();
});
