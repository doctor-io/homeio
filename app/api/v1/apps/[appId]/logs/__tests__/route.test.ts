import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockRequireApiSession, mockListApps, mockReadLogs } = vi.hoisted(() => ({
  mockRequireApiSession: vi.fn(),
  mockListApps: vi.fn(),
  mockReadLogs: vi.fn(),
}));

vi.mock("@/lib/server/modules/auth/api", () => ({ requireApiSession: mockRequireApiSession }));
vi.mock("@/lib/server/modules/apps/service", () => ({ listInstalledApps: mockListApps }));
vi.mock("@/lib/server/modules/docker/logs", async () => {
  const actual = await vi.importActual<typeof import("@/lib/server/modules/docker/logs")>("@/lib/server/modules/docker/logs");
  return { detectLogLevel: actual.detectLogLevel, readDockerContainerLogs: mockReadLogs };
});

import { GET } from "@/app/api/v1/apps/[appId]/logs/route";

const ctx = (appId = "jellyfin") => ({ params: Promise.resolve({ appId }) });
const req = (query = "") => new NextRequest(`http://localhost/api/v1/apps/jellyfin/logs${query}`);

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireApiSession.mockResolvedValue({ session: { userId: "u" }, response: null });
  mockListApps.mockResolvedValue([{ id: "jellyfin", containerName: "jellyfin-main" }]);
  mockReadLogs.mockResolvedValue([{ timestamp: "2026-11-02T14:30:02Z", stream: "stderr", message: "ERROR boom" }]);
});

describe("GET /api/v1/apps/[appId]/logs", () => {
  it("reads the app's own container, clamping the tail", async () => {
    const res = await GET(req("?tail=9999"), ctx());
    expect(res.status).toBe(200);
    expect(mockReadLogs).toHaveBeenCalledWith("jellyfin-main", 500);
    const body = await res.json();
    expect(body.data[0]).toMatchObject({ message: "ERROR boom", level: "ERROR" });
  });

  it("defaults to 50 lines", async () => {
    await GET(req(), ctx());
    expect(mockReadLogs).toHaveBeenCalledWith("jellyfin-main", 50);
  });

  it("answers 404 for an app that is not installed", async () => {
    const res = await GET(req(), ctx("nope"));
    expect(res.status).toBe(404);
    expect(mockReadLogs).not.toHaveBeenCalled();
  });
});
