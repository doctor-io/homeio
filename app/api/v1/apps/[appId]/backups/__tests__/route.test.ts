import { NextResponse } from "next/server";
import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/server/modules/apps/app-backup", () => ({
  AppBackupError: class extends Error {},
  listAppBackups: vi.fn(), runAppBackup: vi.fn(),
}));
vi.mock("@/lib/server/modules/system/backup-service", () => ({ BackupRunningError: class extends Error {} }));
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { AppBackupError, listAppBackups, runAppBackup } from "@/lib/server/modules/apps/app-backup";
import { GET, POST } from "../route";
const context = { params: Promise.resolve({ appId: "demo" }) };
const request = new Request("http://localhost/api/v1/apps/demo/backups");
describe("app backup API", () => {
  it("authenticates both list and creation", async () => {
    const unauthorized = { session: null, response: NextResponse.json({}, { status: 401 }) } as const;
    vi.mocked(requireApiSession).mockResolvedValueOnce(unauthorized).mockResolvedValueOnce(unauthorized);
    expect((await GET(request, context)).status).toBe(401);
    expect((await POST(request, context)).status).toBe(401);
    expect(runAppBackup).not.toHaveBeenCalled();
  });
  it("returns a safe conflict instead of reporting success for unsupported backups", async () => {
    vi.mocked(runAppBackup).mockRejectedValueOnce(new AppBackupError("Stop the entire app"));
    expect((await POST(request, context)).status).toBe(409);
    vi.mocked(listAppBackups).mockResolvedValueOnce([]);
    expect((await GET(request, context)).headers.get("cache-control")).toBe("no-store");
  });
});
