import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  env: { DEMO_MODE: false },
  requireApiSession: vi.fn(),
  jobs: { get: vi.fn(), start: vi.fn(), cancel: vi.fn() },
}));
vi.mock("@/lib/server/env", () => ({ serverEnv: mocks.env }));
vi.mock("@/lib/server/modules/auth/api", () => ({ requireApiSession: mocks.requireApiSession }));
vi.mock("@/lib/server/modules/system/storage-analysis", () => ({ storageAnalysisJobs: mocks.jobs }));
import { GET, POST, DELETE } from "../route";
const base = "http://localhost/api/v1/system/storage-analysis";
const request = (method: string, body?: unknown, suffix = "") => new Request(base + suffix, {
  method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});

describe("storage analysis API", () => {
  beforeEach(() => {
    mocks.env.DEMO_MODE = false;
    mocks.requireApiSession.mockResolvedValue({ session: { sessionId: "s1" }, response: null });
    mocks.jobs.get.mockReturnValue(null);
    mocks.jobs.start.mockReturnValue({ id: "job", status: "running" });
    mocks.jobs.cancel.mockReturnValue({ id: "job", status: "cancelling" });
  });
  it("refuses unauthenticated or locked sessions", async () => {
    for (const status of [401, 423]) {
      mocks.requireApiSession.mockImplementation(async () => ({ session: null, response: new Response(null, { status }) }));
      expect((await GET(request("GET"))).status).toBe(status);
      expect((await POST(request("POST", { path: [] }))).status).toBe(status);
      expect((await DELETE(request("DELETE"))).status).toBe(status);
    }
    expect(mocks.jobs.start).not.toHaveBeenCalled();
  });
  it("disables scans in demo mode", async () => {
    mocks.env.DEMO_MODE = true;
    expect((await POST(request("POST", { path: [] }))).status).toBe(403);
    expect(mocks.jobs.start).not.toHaveBeenCalled();
    expect((await GET(request("GET"))).status).toBe(403);
  });
  it("passes only the authenticated session and a validated path to the job manager", async () => {
    const response = await POST(request("POST", { path: ["AppData"] }));
    expect(response.status).toBe(202);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.jobs.start).toHaveBeenCalledWith("s1", ["AppData"]);
    expect((await POST(request("POST", { path: "/etc" }))).status).toBe(400);
    expect((await POST(request("POST", { path: [], root: "/" }))).status).toBe(400);
    expect((await POST(request("POST", { path: Array(33).fill("a") }))).status).toBe(400);
  });
  it("gets and cancels only the signed-in session's job", async () => {
    expect((await GET(request("GET"))).status).toBe(200);
    expect(mocks.jobs.get).toHaveBeenCalledWith("s1");
    const id = "e893472a-0290-4d3d-8152-49e2447c5843";
    expect((await DELETE(request("DELETE", undefined, `?id=${id}`))).status).toBe(200);
    expect(mocks.jobs.cancel).toHaveBeenCalledWith("s1", id);
    expect((await DELETE(request("DELETE", undefined, "?id=invalid"))).status).toBe(400);
  });
});
