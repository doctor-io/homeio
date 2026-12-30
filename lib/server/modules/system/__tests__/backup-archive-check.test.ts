import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { gzipSync } from "node:zlib";

vi.mock("@/lib/server/modules/system/backup-service", () => ({
  listSystemBackups: vi.fn(),
  resolveManagedBackupRoot: vi.fn(),
}));

import { checkBackupArchive, getBackupArchiveCheck, startLatestBackupArchiveCheck } from "@/lib/server/modules/system/backup-archive-check";
import { listSystemBackups, resolveManagedBackupRoot } from "@/lib/server/modules/system/backup-service";

const id = "backup-2026-12-25T03-00-00Z";
let dir: string;
const bytes = gzipSync(Buffer.from("archive content"));

beforeEach(async () => { dir = await mkdtemp(path.join(os.tmpdir(), "homeio-archive-check-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

describe("archive integrity check", () => {
  it("streams a valid gzip file without changing it", async () => {
    await writeFile(path.join(dir, `${id}.tar.gz`), bytes);
    await expect(checkBackupArchive(dir, { id, sizeBytes: bytes.length })).resolves.toBeUndefined();
  });

  it("rejects a truncated archive even if the size in the record matches", async () => {
    const truncated = bytes.subarray(0, bytes.length - 3);
    await writeFile(path.join(dir, `${id}.tar.gz`), truncated);
    await expect(checkBackupArchive(dir, { id, sizeBytes: truncated.length })).rejects.toThrow();
  });

  it("rejects a wrong size and a missing file", async () => {
    await expect(checkBackupArchive(dir, { id, sizeBytes: bytes.length })).rejects.toThrow();
    await writeFile(path.join(dir, `${id}.tar.gz`), bytes);
    await expect(checkBackupArchive(dir, { id, sizeBytes: 123 })).rejects.toThrow("size");
  });

  it("rejects a corrupt gzip CRC", async () => {
    const corrupt = Buffer.from(bytes);
    corrupt[corrupt.length - 8] ^= 0xFF;
    await writeFile(path.join(dir, `${id}.tar.gz`), corrupt);
    await expect(checkBackupArchive(dir, { id, sizeBytes: corrupt.length })).rejects.toThrow();
  });

  it("rejects traversal and symlinked archive paths", async () => {
    await expect(checkBackupArchive(dir, { id: "../outside", sizeBytes: bytes.length })).rejects.toThrow("identifier");
    await writeFile(path.join(dir, "other"), bytes);
    await symlink(path.join(dir, "other"), path.join(dir, `${id}.tar.gz`));
    await expect(checkBackupArchive(dir, { id, sizeBytes: bytes.length })).rejects.toThrow();
  });
});

describe("latest archive check job", () => {
  const summary = {
    id, sizeBytes: bytes.length, createdAt: "2026-12-25T03:00:00Z", appVersion: "2.1.5", hostname: "example",
    backupPath: "/unused", dbDumpIncluded: true, dataRootIncluded: true, stacksRootIncluded: true,
    storeConfigIncluded: true, status: "completed" as const,
  };

  it("starts once, reports completion, and allows a later check", async () => {
    await writeFile(path.join(dir, `${id}.tar.gz`), bytes);
    vi.mocked(resolveManagedBackupRoot).mockReturnValue(dir);
    vi.mocked(listSystemBackups).mockResolvedValue([summary]);
    const [first, second] = await Promise.all([startLatestBackupArchiveCheck(), startLatestBackupArchiveCheck()]);
    expect(first?.status).toBe("running");
    expect(second).toBe(first);
    await vi.waitFor(() => expect(getBackupArchiveCheck()?.status).toBe("passed"));
    await rm(path.join(dir, `${id}.tar.gz`));
    expect((await startLatestBackupArchiveCheck())?.status).toBe("running");
    await vi.waitFor(() => expect(getBackupArchiveCheck()?.status).toBe("failed"));
  });
});
