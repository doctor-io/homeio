import { describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
vi.mock("@/lib/server/modules/apps/availability-history", () => ({ getAppAvailability: vi.fn(() => ({ runningSamples: 2, unavailableSamples: 1, unknownSamples: 1, lastSampleAt: null })) }));
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { getAppAvailability } from "@/lib/server/modules/apps/availability-history";
import { GET } from "../route";

const request = new Request("http://localhost/api/v1/apps/demo/availability");
const context = { params: Promise.resolve({ appId: "demo" }) };
describe("availability API", () => {
  it("requires a session", async () => {
    vi.mocked(requireApiSession).mockResolvedValueOnce({ session: null, response: NextResponse.json({}, { status: 401 }) });
    expect((await GET(request, context)).status).toBe(401);
    expect(getAppAvailability).not.toHaveBeenCalled();
  });
  it("returns the app's observed samples with no caching", async () => {
    const response = await GET(request, context);
    expect(getAppAvailability).toHaveBeenCalledWith("demo");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect((await response.json()).data.runningSamples).toBe(2);
  });
});
