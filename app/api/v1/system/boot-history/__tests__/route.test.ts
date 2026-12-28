import { NextResponse } from "next/server";
import { expect, it, vi } from "vitest";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { getBootHistory } from "@/lib/server/modules/system/boot-history";
import { GET } from "@/app/api/v1/system/boot-history/route";

vi.mock("@/lib/server/modules/system/boot-history", () => ({ getBootHistory: vi.fn(async () => ({
  status: "unavailable", reason: "container", uptimeSeconds: null, estimatedBootAt: null,
  sessions: [], limit: 30, checkedAt: "2026-12-28T00:00:00.000Z",
})) }));

const request = () => new Request("http://localhost/api/v1/system/boot-history");
it("returns authenticated boot history without caching", async () => {
  const response = await GET(request());
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toMatchObject({ data: { status: "unavailable", reason: "container" } });
});
it("rejects an unauthenticated request without reading boot history", async () => {
  vi.mocked(requireApiSession).mockResolvedValueOnce({ session: null, response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) });
  const response = await GET(request());
  expect(response.status).toBe(401);
  expect(getBootHistory).not.toHaveBeenCalled();
});
