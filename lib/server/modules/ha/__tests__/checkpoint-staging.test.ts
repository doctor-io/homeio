import { randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createCheckpointStaging } from "../checkpoint-staging";

describe("HA checkpoint-specific staging", () => {
  it("preserves previous checkpoints and rejects reuse, traversal and unsafe roots", async () => {
    const root = await mkdtemp(join(tmpdir(), "homeio-ha-staging-"));
    try {
      const firstId = randomUUID(), secondId = randomUUID();
      const first = await createCheckpointStaging(root, firstId);
      await writeFile(join(first.path, "verified-data"), "previous");
      const second = await createCheckpointStaging(root, secondId);
      expect(second.path).toBe(join(root, secondId));
      expect(second.inode).not.toBe(first.inode);
      expect(await readFile(join(first.path, "verified-data"), "utf8")).toBe("previous");
      await expect(createCheckpointStaging(root, firstId)).rejects.toMatchObject({ code: "conflict" });
      await expect(createCheckpointStaging(root, "../escape")).rejects.toThrow();
      const alias = join(root, "link");
      await symlink(second.path, alias);
      await expect(createCheckpointStaging(alias, randomUUID())).rejects.toThrow();
      const unsafe = join(root, "unsafe");
      await mkdir(unsafe);
      await chmod(unsafe, 0o755);
      await expect(createCheckpointStaging(unsafe, randomUUID())).rejects.toMatchObject({ code: "unsafe-path" });
      const occupied = randomUUID();
      await symlink(second.path, join(root, occupied));
      await expect(createCheckpointStaging(root, occupied)).rejects.toMatchObject({ code: "conflict" });
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
