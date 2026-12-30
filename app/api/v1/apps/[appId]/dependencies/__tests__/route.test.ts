import { NextResponse } from "next/server";
import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/server/modules/apps/stacks-repository", () => ({ findInstalledStackByAppId: vi.fn() }));
vi.mock("@/lib/server/modules/apps/dependencies", () => ({ getAppDependencies: vi.fn() }));
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { findInstalledStackByAppId } from "@/lib/server/modules/apps/stacks-repository";
import { getAppDependencies } from "@/lib/server/modules/apps/dependencies";
import { GET } from "../route";
const request = new Request("http://localhost/api/v1/apps/demo/dependencies");
const context = { params: Promise.resolve({ appId: "demo" }) };
describe("dependencies endpoint", () => {
  it("requires a session", async () => {
    vi.mocked(requireApiSession).mockResolvedValueOnce({ session: null, response: NextResponse.json({}, { status: 401 }) });
    expect((await GET(request, context)).status).toBe(401);
    expect(findInstalledStackByAppId).not.toHaveBeenCalled();
  });
  it("returns no-store status data for installed apps only", async () => {
    vi.mocked(findInstalledStackByAppId).mockResolvedValueOnce(null);
    expect((await GET(request, context)).status).toBe(404);
    vi.mocked(findInstalledStackByAppId).mockResolvedValueOnce({ status: "installed" } as Awaited<ReturnType<typeof findInstalledStackByAppId>>);
    vi.mocked(getAppDependencies).mockResolvedValueOnce({ services: [], runtimeAvailable: false, incompleteDefinition: false });
    const response = await GET(request, context);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect((await response.json()).data.runtimeAvailable).toBe(false);
  });
});
