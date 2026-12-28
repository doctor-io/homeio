import { NextResponse } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";
import { requireApiSession, requireElevatedSession } from "@/lib/server/modules/auth/api";
import { GET as list } from "@/app/api/v1/system/services/route";
import { GET as detail } from "@/app/api/v1/system/services/detail/route";
import { GET as logs } from "@/app/api/v1/system/services/logs/route";
import { POST } from "@/app/api/v1/system/services/action/route";
import { getHostServices, getHostService, getHostServiceLogs, performHostServiceAction, HostServiceError } from "@/lib/server/modules/system/system-services";

vi.mock("@/lib/server/modules/system/system-services", async (original) => {
  const actual = await original<typeof import("@/lib/server/modules/system/system-services")>();
  return { ...actual, getHostServices: vi.fn(), getHostService: vi.fn(), getHostServiceLogs: vi.fn(), performHostServiceAction: vi.fn() };
});
const origin = "http://localhost/api/v1/system/services";
const post = (body: unknown) => new Request(`${origin}/action`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const confirmation = { unit: "cups.service", action: "restart", confirmed: true };

beforeEach(() => {
  vi.mocked(getHostServices).mockResolvedValue({ status: "available", reason: null, checkedAt: "2026-12-28T00:00:00Z", services: [] });
  vi.mocked(getHostServiceLogs).mockResolvedValue({ status: "available", limit: 50, entries: [] });
  vi.mocked(performHostServiceAction).mockResolvedValue({ accepted: true });
});
it.each([list, detail, logs])("blocks unauthenticated reads", async (handler) => {
  vi.mocked(requireApiSession).mockResolvedValueOnce({ session: null, response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) });
  expect((await handler(new Request(origin + "?unit=cups.service"))).status).toBe(401);
  expect(getHostServices).not.toHaveBeenCalled();
  expect(getHostService).not.toHaveBeenCalled();
  expect(getHostServiceLogs).not.toHaveBeenCalled();
});
it("returns no-store list and logs responses", async () => {
  const response = await list(new Request(origin));
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toMatchObject({ data: { status: "available" } });
  const logResponse = await logs(new Request(origin + "/logs?unit=cups.service"));
  expect(logResponse.headers.get("cache-control")).toBe("no-store");
  expect(getHostServiceLogs).toHaveBeenCalledWith("cups.service");
});
it("maps detail validation failures without leaking host output", async () => {
  vi.mocked(getHostService).mockRejectedValueOnce(new HostServiceError("Invalid service", "invalid_service", 400));
  const response = await detail(new Request(origin + "/detail?unit=*"));
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ code: "invalid_service" });
});
it("blocks mutation without elevated authentication", async () => {
  vi.mocked(requireElevatedSession).mockResolvedValueOnce({ session: null, response: NextResponse.json({ code: "elevation_required" }, { status: 403 }) });
  expect((await POST(post(confirmation))).status).toBe(403);
  expect(performHostServiceAction).not.toHaveBeenCalled();
});
it.each([{ unit: "cups.service", action: "restart" }, { ...confirmation, action: "enable" }, { ...confirmation, confirmed: false }, { ...confirmation, extra: "flag" }, null])("rejects malformed mutations %j", async (body) => {
  expect((await POST(post(body))).status).toBe(400);
  expect(performHostServiceAction).not.toHaveBeenCalled();
});
it("returns authenticated confirmed action and maps refusal", async () => {
  const response = await POST(post(confirmation));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ data: { accepted: true } });
  expect(performHostServiceAction).toHaveBeenCalledWith(confirmation);
  vi.mocked(performHostServiceAction).mockRejectedValueOnce(new HostServiceError("Read-only", "service_protected", 403));
  const refused = await POST(post(confirmation));
  expect(refused.status).toBe(403);
  expect(await refused.json()).toMatchObject({ code: "service_protected" });
});
