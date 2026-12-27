import { NextRequest, NextResponse } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { requireApiSession } from "@/lib/server/modules/auth/api";

vi.mock("@/lib/server/modules/system/backup-archive-check", () => ({
  getBackupArchiveCheck: vi.fn(),
  startLatestBackupArchiveCheck: vi.fn(),
}));

import { GET, POST } from "@/app/api/v1/system/backups/archive-check/route";
import { getBackupArchiveCheck, startLatestBackupArchiveCheck } from "@/lib/server/modules/system/backup-archive-check";

const request = () => new NextRequest("http://localhost/api/v1/system/backups/archive-check");
const running = { backupId: "backup-2026-12-25T03-00-00Z", status: "running", finishedAt: null } as const;

describe("backup archive check API", () => {
  it.each([GET, POST])("requires a session", async (handler) => {
    vi.mocked(requireApiSession).mockResolvedValueOnce({
      session: null,
      response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    expect((await handler(request())).status).toBe(401);
    expect(startLatestBackupArchiveCheck).not.toHaveBeenCalled();
    expect(getBackupArchiveCheck).not.toHaveBeenCalled();
  });

  it("returns the existing status without starting a check", async () => {
    vi.mocked(getBackupArchiveCheck).mockReturnValueOnce(running);
    const response = await GET(request());
    expect(await response.json()).toEqual({ data: running });
    expect(startLatestBackupArchiveCheck).not.toHaveBeenCalled();
  });

  it("accepts a check without waiting for it to finish", async () => {
    vi.mocked(startLatestBackupArchiveCheck).mockResolvedValueOnce(running);
    const response = await POST(request());
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ data: running });
  });

  it("returns 404 when there is no completed local backup", async () => {
    vi.mocked(startLatestBackupArchiveCheck).mockResolvedValueOnce(null);
    expect((await POST(request())).status).toBe(404);
  });
});
