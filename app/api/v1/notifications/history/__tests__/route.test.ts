import { describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
vi.mock("@/lib/server/modules/notifications/service", () => ({ listNotificationHistory: vi.fn(async () => []) }));
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { listNotificationHistory } from "@/lib/server/modules/notifications/service";
import { GET } from "../route";

describe("notification history API", () => {
  const request = new Request("http://localhost/api/v1/notifications/history");
  it("requires authentication", async () => {
    vi.mocked(requireApiSession).mockResolvedValueOnce({ session: null, response: NextResponse.json({}, { status: 401 }) });
    expect((await GET(request)).status).toBe(401);
    expect(listNotificationHistory).not.toHaveBeenCalled();
  });
  it("returns history without caching", async () => {
    const rows = [{ id: "1", title: "Backup complete", body: "Done", kind: "success" as const, category: "maintenance" as const, read: true, createdAt: "2026-10-01T00:00:00Z" }];
    vi.mocked(listNotificationHistory).mockResolvedValueOnce(rows);
    const response = await GET(request);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ notifications: rows });
  });
});
