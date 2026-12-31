import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { rewriteReplicatedComposePaths } from "../adapters";

describe("rewriteReplicatedComposePaths", () => {
  it("maps the other computer's app-data paths onto this computer", async () => {
    const root = await mkdtemp(join(tmpdir(), "ha-compose-"));
    const stacks = join(root, "stacks");
    await mkdir(join(stacks, "custom-memos"), { recursive: true });
    await writeFile(join(stacks, "custom-memos", "docker-compose.yml"),
      "services:\n  memos:\n    volumes:\n" +
      "      - /tmp/ha-live/a/DATA/AppData/custom-memos/var/opt/memos:/var/opt/memos\n" +
      "      - /DATA/photos:/photos:ro\n");
    const rewritten = await rewriteReplicatedComposePaths({
      stacksRoot: stacks,
      appDataRoot: "/tmp/ha-live/b/DATA/AppData",
      filesRoot: "/tmp/ha-live/b/DATA",
    });
    expect(rewritten).toBe(1);
    const content = await readFile(
      join(stacks, "custom-memos", "docker-compose.yml"), "utf8");
    expect(content).toContain(
      "/tmp/ha-live/b/DATA/AppData/custom-memos/var/opt/memos:/var/opt/memos");
    expect(content).toContain("/tmp/ha-live/b/DATA/photos:/photos:ro");
    // Idempotent: local paths are left alone.
    expect(await rewriteReplicatedComposePaths({
      stacksRoot: stacks,
      appDataRoot: "/tmp/ha-live/b/DATA/AppData",
      filesRoot: "/tmp/ha-live/b/DATA",
    })).toBe(0);
  });
});
