import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/server/modules/apps/stacks-repository", () => ({ listInstalledStacksFromDb: vi.fn(async () => []) }));
vi.mock("@/lib/server/modules/system/backup-service", () => ({ listSystemBackups: vi.fn(async () => []) }));
import { inspectMigrationCompose, getMigrationReadiness } from "../migration-readiness";
import { listSystemBackups } from "../backup-service";

describe("migration readiness", () => {
  it("flags literal platform mismatch and never returns image or environment details", () => {
    const result = inspectMigrationCompose("services:\n  app:\n    image: secret-registry/app\n    platform: linux/amd64\n    environment: {PASSWORD: secret}\n    volumes: [/private:/data]", "arm64");
    expect(result).toEqual({ platformDeclarations: ["linux/amd64"], platformCheck: "mismatch", externalStorageReview: true });
    expect(JSON.stringify(result)).not.toMatch(/secret|private/);
  });
  it("distinguishes explicit matches from missing platform metadata", () => {
    expect(inspectMigrationCompose("services: {a: {platform: linux/arm64/v8}}", "arm64").platformCheck).toBe("matches");
    expect(inspectMigrationCompose("services: {a: {image: redis}}", "arm64").platformCheck).toBe("unknown");
    expect(inspectMigrationCompose("services: {a: {platform: linux/arm64, build: .}}", "arm64").platformCheck).toBe("unknown");
  });
  it("distinguishes no backup from an unreadable backup inventory", async () => {
    expect(await getMigrationReadiness("amd64")).toMatchObject({ backupInventoryAvailable: true, latestBackup: null, apps: [] });
    vi.mocked(listSystemBackups).mockRejectedValueOnce(new Error("unavailable"));
    expect(await getMigrationReadiness("amd64")).toMatchObject({ backupInventoryAvailable: false, latestBackup: null });
  });
});
