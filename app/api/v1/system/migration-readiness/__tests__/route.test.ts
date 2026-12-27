import { NextResponse } from "next/server";
import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/server/modules/system/migration-readiness", () => ({ getMigrationReadiness: vi.fn() }));
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { getMigrationReadiness } from "@/lib/server/modules/system/migration-readiness";
import { GET } from "../route";
const request = (target: string) => new Request("http://localhost/api/v1/system/migration-readiness?target=" + target);
describe("migration readiness API", () => {
  it("requires an authenticated session", async () => {
    vi.mocked(requireApiSession).mockResolvedValueOnce({ session: null, response: NextResponse.json({}, { status: 401 }) });
    expect((await GET(request("amd64"))).status).toBe(401);
    expect(getMigrationReadiness).not.toHaveBeenCalled();
  });
  it("rejects unsupported targets and returns no-store report for supported target", async () => {
    expect((await GET(request("random"))).status).toBe(400);
    vi.mocked(getMigrationReadiness).mockResolvedValueOnce({ sourceArchitecture: "x64", targetArchitecture: "arm64", appDataFreeBytes: null, latestBackup: null, backupInventoryAvailable: true, apps: [] });
    const response = await GET(request("arm64"));
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(getMigrationReadiness).toHaveBeenCalledWith("arm64");
  });
});
