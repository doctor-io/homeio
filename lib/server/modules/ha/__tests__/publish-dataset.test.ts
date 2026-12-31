import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clearFreshDatasetTree, datasetPublishPaths, publishMaterializedDataset,
} from "../publish-dataset";

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "homeio-ha-publish-")); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe("publishing a copied folder during a switch", () => {
  it("normal folder swaps by rename and keeps the old tree aside", async () => {
    const live = join(root, "stacks");
    await mkdir(join(live, "memos"), { recursive: true });
    await writeFile(join(live, "memos", "docker-compose.yml"), "old");
    const paths = await datasetPublishPaths(live, "abcdef012345");
    expect(paths.inPlace).toBe(false);
    await mkdir(join(paths.fresh, "memos"), { recursive: true });
    await writeFile(join(paths.fresh, "memos", "docker-compose.yml"), "new");
    const { preserved } = await publishMaterializedDataset({ live, paths });
    expect(await readFile(join(live, "memos", "docker-compose.yml"), "utf8")).toBe("new");
    expect(await readFile(join(preserved, "memos", "docker-compose.yml"), "utf8")).toBe("old");
  });

  it("mounted folder swaps in place under reserved names", async () => {
    const live = join(root, "stacks");
    await mkdir(join(live, "memos"), { recursive: true });
    await writeFile(join(live, "memos", "docker-compose.yml"), "old");
    await writeFile(join(live, "stale.txt"), "stale");
    const paths = await datasetPublishPaths(live, "abcdef012345", { forceInPlace: true });
    expect(paths.fresh).toBe(join(live, ".ha-new-abcdef012345"));
    await mkdir(join(paths.fresh, "memos"), { recursive: true });
    await writeFile(join(paths.fresh, "memos", "docker-compose.yml"), "new");
    const { preserved } = await publishMaterializedDataset({ live, paths });
    expect(preserved).toBe(join(live, ".ha-pre-abcdef012345"));
    expect(await readFile(join(live, "memos", "docker-compose.yml"), "utf8")).toBe("new");
    expect(await readFile(join(preserved, "memos", "docker-compose.yml"), "utf8")).toBe("old");
    expect(await readFile(join(preserved, "stale.txt"), "utf8")).toBe("stale");
    expect((await readdir(live)).sort()).toEqual([".ha-pre-abcdef012345", "memos"]);
  });

  it("a retry never overwrites an older kept-aside tree and clears leftovers", async () => {
    const live = join(root, "files");
    await mkdir(live, { recursive: true });
    await writeFile(join(live, "a.txt"), "current");
    const paths = await datasetPublishPaths(live, "abcdef012345", { forceInPlace: true });
    await mkdir(join(live, ".ha-pre-abcdef012345"), { recursive: true });
    await writeFile(join(live, ".ha-pre-abcdef012345", "a.txt"), "older");
    await mkdir(paths.fresh, { recursive: true });
    await writeFile(join(paths.fresh, "leftover"), "partial");
    await clearFreshDatasetTree(paths.fresh);
    await mkdir(paths.fresh, { recursive: true });
    await writeFile(join(paths.fresh, "a.txt"), "new");
    const { preserved } = await publishMaterializedDataset({ live, paths });
    expect(preserved).toBe(join(live, ".ha-pre-abcdef012345-2"));
    expect(await readFile(join(live, ".ha-pre-abcdef012345", "a.txt"), "utf8")).toBe("older");
    expect(await readFile(join(preserved, "a.txt"), "utf8")).toBe("current");
    expect(await readFile(join(live, "a.txt"), "utf8")).toBe("new");
  });
});
