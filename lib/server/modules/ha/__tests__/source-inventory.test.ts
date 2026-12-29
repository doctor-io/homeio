import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile, link, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runHaInventory } from "@/lib/server/platform/ha-inventory";
import { inspectManagedRoot } from "../storage-measure";
import { stageSourceFile } from "../source-file";
import { ReplicationBudget } from "../resource-budget";
import { consumeSourceInventory } from "../source-inventory";
import type { ManifestScope } from "../replica-manifest";

let root: string, source: string, spool: string;
const limits = { entries: 100, spoolBytes: 1024 * 1024, bytesPerSecond: 128 * 1024 * 1024, children: 100, reserveBytes: 0 };
const scope: ManifestScope = { version: 1, clusterId: randomUUID(), generation: 1, sourceNodeId: randomUUID(), targetNodeId: randomUUID(),
  checkpointId: randomUUID(), previousCheckpointDigest: null, planDigest: "a".repeat(64), datasetId: "files" };
const signal = () => new AbortController().signal;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "homeio-ha-source-"));
  source = join(root, "source"); spool = join(root, "spool");
  await mkdir(source, { mode: 0o700 }); await mkdir(spool, { mode: 0o700 });
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });
async function run() { return runHaInventory(await inspectManagedRoot(source), await inspectManagedRoot(spool), limits, signal()); }
async function consume(onEntry?: Parameters<typeof consumeSourceInventory>[0]["onEntry"]) {
  return consumeSourceInventory({ spool: await inspectManagedRoot(spool), scope, signal: signal(), maxSpoolBytes: limits.spoolBytes, onEntry });
}

describe("native source manifest collection", () => {
  it("runs the real fixed Python helper and streams validated source metadata and bytes", async () => {
    const content = Buffer.from("test-only data");
    await writeFile(join(source, "a"), content);
    await mkdir(join(source, "nested"));
    await writeFile(join(source, "nested", "empty"), "");
    await run();
    const descriptors: string[] = [];
    const result = await consume(async (_entry, file) => { if (file) descriptors.push(file.sha256); });
    expect(result).toMatchObject({ entries: 4, files: 2, bytes: content.length });
    expect(descriptors[0]).toBe(createHash("sha256").update(content).digest("hex"));
    const before = await readFile(join(spool, "manifest.ndjson"));
    await expect(run()).rejects.toThrow("HA source inventory blocked");
    expect(await readFile(join(spool, "manifest.ndjson"))).toEqual(before);
  });

  it("streams actual source bytes through the rate gate into verified private staging", async () => {
    const data = Buffer.alloc(600 * 1024, 42);
    await mkdir(join(source, "nested"));
    await writeFile(join(source, "nested", "sample"), data);
    await writeFile(join(source, "zero"), "");
    const target = join(root, "target");
    await mkdir(target, { mode: 0o700 });
    await run();
    const src = await inspectManagedRoot(source);
    const result = await new ReplicationBudget(128 * 1024 * 1024).run(signal(), async () => {}, gate =>
      consume(async (entry, file) => {
        if (entry.kind !== "file" || !file) return;
        await stageSourceFile({ root: src, entry, expected: file, directory: target, gate, signal: signal() });
        expect(await readFile(join(target, "file-" + file.id))).toEqual(entry.bytes ? data : Buffer.alloc(0));
      }));
    expect(result).toMatchObject({ files: 2, bytes: data.length });
  });

  it("blocks a source changed or replaced by a symlink after inventory", async () => {
    const path = join(source, "sample");
    await writeFile(path, "before");
    await run();
    const target = join(root, "target");
    await mkdir(target, { mode: 0o700 });
    const src = await inspectManagedRoot(source);
    const attempt = () => new ReplicationBudget().run(signal(), async () => {}, gate =>
      consume(async (entry, file) => {
        if (entry.kind === "file" && file) await stageSourceFile({ root: src, entry, expected: file, directory: target, gate, signal: signal() });
      }));
    await writeFile(path, "different");
    await expect(attempt()).rejects.toThrow();
    await rm(path);
    await symlink(join(spool, "manifest.ndjson"), path);
    await expect(attempt()).rejects.toThrow();
  });

  it("blocks unsupported links/special modes, wrong roots and insufficient reservation", async () => {
    const file = join(source, "a");
    await writeFile(file, "test");
    await symlink(file, join(source, "symlink"));
    await expect(run()).rejects.toThrow();
    await rm(join(source, "symlink"));
    await link(file, join(source, "hardlink"));
    await expect(run()).rejects.toThrow();
    await rm(join(source, "hardlink"));
    await chmod(file, 0o4755);
    await expect(run()).rejects.toThrow();
    await chmod(file, 0o600);
    const src = await inspectManagedRoot(source), dst = await inspectManagedRoot(spool);
    await expect(runHaInventory(src, { ...dst, inode: "0" }, limits, signal())).rejects.toThrow();
    await expect(runHaInventory(src, dst, { ...limits, reserveBytes: Number.MAX_SAFE_INTEGER }, signal())).rejects.toThrow();
    await expect(readFile(join(spool, "manifest.ndjson"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("cancels a slow inventory without publishing a manifest", async () => {
    await writeFile(join(source, "large"), Buffer.alloc(2 * 1024 * 1024));
    const src = await inspectManagedRoot(source), dst = await inspectManagedRoot(spool);
    const controller = new AbortController();
    const task = runHaInventory(src, dst, { ...limits, bytesPerSecond: 64 * 1024 }, controller.signal);
    setTimeout(() => controller.abort(), 100);
    await expect(task).rejects.toThrow();
    await expect(readFile(join(spool, "manifest.ndjson"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects a changed manifest during ingestion and a truncated or oversized line", async () => {
    await writeFile(join(source, "a"), "test");
    await run();
    const path = join(spool, "manifest.ndjson");
    const original = await readFile(path);
    await expect(consume(async () => { await writeFile(path, original); })).rejects.toMatchObject({ code: "conflict" });
    await writeFile(path, original.subarray(0, original.length - 1));
    await expect(consume()).rejects.toMatchObject({ code: "invalid" });
    await writeFile(path, Buffer.alloc(20 * 1024, 65));
    await expect(consume()).rejects.toMatchObject({ code: "invalid" });
  });
});
