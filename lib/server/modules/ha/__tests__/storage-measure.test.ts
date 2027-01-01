import { link, mkdir, mkdtemp, open, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { measureManagedDataset, measureTargetDirectory } from "../storage-measure";

describe("HA local storage measurement", () => {
  it("counts sparse logical bytes and hardlinked copies conservatively; incomplete scans block", async () => {
    const root = await mkdtemp(join(tmpdir(), "homeio-ha-measure-"));
    const signal = new AbortController().signal;
    try {
      const file = await open(join(root, "sparse"), "wx", 0o600);
      try { await file.truncate(8 * 1024 ** 2); }
      finally { await file.close(); }
      await link(join(root, "sparse"), join(root, "copy"));
      const measured = await measureManagedDataset(root, { signal });
      expect(measured.bytes).toBeGreaterThanOrEqual(16 * 1024 ** 2);
      expect(measured.stagingBytes).toBeGreaterThanOrEqual(8 * 1024 ** 2);
      expect(measured.entries).toBe(3);
      await expect(measureManagedDataset(root, { signal, maxEntries: 1 })).rejects.toMatchObject({ code: "conflict" });
      await symlink("/etc", join(root, "outside"));
      await expect(measureManagedDataset(root, { signal })).rejects.toMatchObject({ code: "conflict" });
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("fresh files root with .Shared/.Network views measures cleanly (approve regression)", async () => {
    const root = await mkdtemp(join(tmpdir(), "homeio-ha-fresh-"));
    const signal = new AbortController().signal;
    try {
      await mkdir(join(root, ".Shared")); await mkdir(join(root, ".Network"));
      await mkdir(join(root, "Documents"));
      await writeFile(join(root, "hello.txt"), "hello\n");
      const measured = await measureManagedDataset(root, { signal });
      expect(measured.entries).toBeGreaterThan(0);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("groups two actual paths on one filesystem and detects unrelated data without modifying it", async () => {
    const root = await mkdtemp(join(tmpdir(), "homeio-ha-target-"));
    try {
      const a = join(root, "a"), b = join(root, "b");
      await mkdir(a);
      await mkdir(b);
      const first = await measureTargetDirectory(a, { writeProbe: false });
      const second = await measureTargetDirectory(b, { writeProbe: false });
      expect(first.filesystemId).toBe(second.filesystemId);
      expect(first.filesystemPath).not.toBe(second.filesystemPath);
      expect(first.availableBytes).toBeGreaterThanOrEqual(0);
      expect(first.existing).toBe("empty");
      expect(first.unixOwnership).toBe(false);
      await writeFile(join(a, "unrelated"), "preserve me");
      expect((await measureTargetDirectory(a, { writeProbe: false })).existing).toBe("unknown");
      await symlink(a, join(root, "link"));
      await expect(measureTargetDirectory(join(root, "link"), { writeProbe: false })).rejects.toMatchObject({ code: "unsafe-path" });
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
