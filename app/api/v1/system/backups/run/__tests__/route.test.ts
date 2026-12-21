import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/server/modules/system/backup-service", () => ({
  runSystemBackupNow: vi.fn(),
  BackupRunningError: class BackupRunningError extends Error {},
}));

import { POST } from "@/app/api/v1/system/backups/run/route";
import { BackupRunningError, runSystemBackupNow } from "@/lib/server/modules/system/backup-service";
import { ProcessError } from "@/lib/server/platform/process";

function post() {
  return POST(
    new NextRequest("http://localhost/api/v1/system/backups/run", {
      method: "POST",
      headers: { cookie: "homeio_session=session-token" },
    }),
  );
}

describe("POST /api/v1/system/backups/run", () => {
  it("says a backup is already running, as a 409", async () => {
    vi.mocked(runSystemBackupNow).mockRejectedValueOnce(new BackupRunningError());
    expect((await post()).status).toBe(409);
  });

  it("returns 202 and backup metadata for authenticated users", async () => {
    vi.mocked(runSystemBackupNow).mockResolvedValueOnce({
      id: "backup-1",
      createdAt: "2026-03-08T09:00:00.000Z",
      sizeBytes: 1024,
      appVersion: "0.1.72",
      hostname: "home-node",
      backupPath: "/DATA/Backups/homeio/backup-1.tar.gz",
      dbDumpIncluded: true,
      dataRootIncluded: true,
      stacksRootIncluded: true,
      storeConfigIncluded: true,
      status: "completed",
    });

    const response = await POST(
      new NextRequest("http://localhost/api/v1/system/backups/run", {
        method: "POST",
        headers: {
          cookie: "homeio_session=session-token",
        },
      }),
    );
    const json = (await response.json()) as { data: { accepted: boolean; backup: { id: string } } };

    expect(response.status).toBe(202);
    expect(json.data.accepted).toBe(true);
    expect(json.data.backup.id).toBe("backup-1");
  });

  it("says which tool is missing, as a 409, when this host cannot back up", async () => {
    // What the platform throws when pg_dump is not installed, as in the Docker image.
    vi.mocked(runSystemBackupNow).mockRejectedValueOnce(
      new ProcessError("pg_dump", Object.assign(new Error("spawn pg_dump ENOENT"), { code: "ENOENT" })),
    );

    const response = await post();
    const json = (await response.json()) as { error: string; code: string };

    expect(response.status).toBe(409);
    expect(json).toEqual({ error: "pg_dump is not available on this host", code: "unavailable_on_host" });
  });

  it("keeps a real failure a 500", async () => {
    vi.mocked(runSystemBackupNow).mockRejectedValueOnce(new Error("disk full"));

    const response = await post();

    expect(response.status).toBe(500);
  });
});
