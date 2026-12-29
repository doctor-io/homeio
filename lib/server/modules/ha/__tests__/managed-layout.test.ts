import { mkdtemp, mkdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bindManagedLayout } from "../managed-layout";
import { inspectManagedRoot } from "../storage-measure";

const source = {
  datasetId: "docs", path: "/DATA/Documents", filesystemId: "dev-8:1",
  filesystemPath: "/Documents", mountId: "22", inode: "42", localPersistent: true,
};
const protectedRoot = {
  path: "/DATA/Backups", filesystemId: "dev-8:1", filesystemPath: "/Backups",
  mountId: "22", inode: "43", localPersistent: true,
};
const layout = { planDigest: "a".repeat(64), expectedDatasetIds: ["docs"], selected: [source], protectedRoots: [protectedRoot] };

describe("HA local managed layout binding", () => {
  it("binds exact approved datasets and stable mount/inode identity", () => {
    const digest = bindManagedLayout(layout);
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(bindManagedLayout({ ...layout })).toBe(digest);
    expect(bindManagedLayout({ ...layout, selected: [{ ...source, mountId: "23" }] })).not.toBe(digest);
    expect(bindManagedLayout({ ...layout, selected: [{ ...source, inode: "44" }] })).not.toBe(digest);
    expect(() => bindManagedLayout({ ...layout, expectedDatasetIds: ["docs", "missing"] })).toThrow();
    expect(() => bindManagedLayout({ ...layout, selected: [source, source] })).toThrow();
  });

  it("rejects overlapping roots, protected bind aliases, broad roots and unsupported filesystems", () => {
    const invalid = [
      { ...source, path: "/DATA", filesystemPath: "/" },
      { ...source, path: "/elsewhere", filesystemPath: "/Backups/subfolder", mountId: "90" },
      { ...source, path: "/elsewhere", inode: protectedRoot.inode },
      { ...source, path: "/etc/other", filesystemId: "dev-8:4" },
      { ...source, localPersistent: false },
      { ...source, path: "/DATA/../etc" },
    ];
    for (const candidate of invalid) {
      expect(() => bindManagedLayout({ ...layout, selected: [candidate] })).toThrow();
    }
    const second = { ...source, datasetId: "app", path: "/different", filesystemPath: "/Documents/subfolder", inode: "40", mountId: "24" };
    expect(() => bindManagedLayout({ ...layout, expectedDatasetIds: ["docs", "app"], selected: [source, second] })).toThrow();
  });

  it("reads actual mount identity without mutation and rejects symlink roots", async () => {
    const root = await mkdtemp(join(tmpdir(), "homeio-ha-layout-"));
    try {
      const dir = join(root, "data");
      await mkdir(dir);
      const measured = await inspectManagedRoot(dir);
      expect(measured).toMatchObject({ path: dir, filesystemId: expect.stringMatching(/^dev-\d+:\d+$/), inode: expect.stringMatching(/^\d+$/) });
      expect(await inspectManagedRoot(dir)).toEqual(measured);
      await symlink(dir, join(root, "alias"));
      await expect(inspectManagedRoot(join(root, "alias"))).rejects.toMatchObject({ code: "unsafe-path" });
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
