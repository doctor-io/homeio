import { randomUUID, createHash } from "node:crypto";
import { mkdtemp, readFile, rm, mkdir, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ReplicaManifest, type ManifestScope, type ManifestEntry } from "../replica-manifest";
import { receiveDataset, type DatasetOffer } from "../dataset-stream";
import { inspectManagedRoot } from "../storage-measure";
import { ReplicationBudget } from "../resource-budget";

let root: string, target: string;
const meta = { mode: 0o700, uid: 0, gid: 0, mtimeNs: "0" };
const content = Buffer.from("sample");
const scope: ManifestScope = { version: 1, clusterId: randomUUID(), sourceNodeId: randomUUID(), targetNodeId: randomUUID(),
  generation: 1, checkpointId: randomUUID(), previousCheckpointDigest: null, planDigest: "f".repeat(64), datasetId: "files" };
const entries: ManifestEntry[] = [
  { ...meta, path: "", kind: "directory" },
  { ...meta, path: "file", kind: "file", bytes: content.length, sha256: createHash("sha256").update(content).digest("hex") },
];
const builder = new ReplicaManifest(scope);
for (const entry of entries) builder.append(entry);
const offer: DatasetOffer = { scope, summary: builder.finish(), maxSpoolBytes: 1024 * 1024 };
function frame(entry: unknown) {
  const record = Buffer.from(JSON.stringify(entry));
  const len = Buffer.alloc(4); len.writeUInt32BE(record.length);
  return Buffer.concat([len, record]);
}
const frames = () => [frame(entries[0]), frame(entries[1]), content, Buffer.alloc(4)];
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "homeio-ha-dataset-")); target = join(root, "stage"); await mkdir(target, { mode: 0o700 }); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });
async function receive(chunks: Buffer[], dir = awaitRoot(), override = offer) {
  const signal = new AbortController().signal;
  const directory = await dir;
  return new ReplicationBudget(128 * 1024 * 1024).run(signal, async () => {}, gate =>
    receiveDataset({ stream: Readable.from(chunks), directory, offer: override, gate, signal }));
}
function awaitRoot() { return inspectManagedRoot(target); }

describe("HA bounded dataset frame receiver", () => {
  it("handles frame fragmentation and refuses trailing data, truncated data and wrong hashes", async () => {
    const cases = [
      [...frames(), Buffer.from("trailing")],
      frames().slice(0, 3),
      [frame(entries[0]), frame(entries[1]), Buffer.from("broken"), Buffer.alloc(4)],
    ];
    for (const chunks of cases) {
      await expect(receive(chunks)).rejects.toThrow();
      await expect(readFile(join(target, "manifest.ndjson"))).rejects.toMatchObject({ code: "ENOENT" });
      await rm(target, { recursive: true }); await mkdir(target, { mode: 0o700 });
    }
    const bytes = Buffer.concat(frames());
    const fragmented = [...bytes].map(byte => Buffer.from([byte]));
    expect(await receive(fragmented)).toEqual(offer.summary);
  });

  it("rejects claimed sizes beyond the authorized manifest and oversized metadata", async () => {
    const oversized = Buffer.alloc(4); oversized.writeUInt32BE(16 * 1024 + 1);
    await expect(receive([oversized])).rejects.toThrow();
    await expect(receive([frame(entries[0]), frame({ ...entries[1], bytes: 10_000_000 })])).rejects.toThrow();
    await expect(readFile(join(target, "manifest.ndjson"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("never overwrites another attempt or writes to a replaced directory", async () => {
    await writeFile(join(target, "existing"), "untouched");
    await expect(receive(frames())).rejects.toThrow();
    expect(await readFile(join(target, "existing"), "utf8")).toBe("untouched");
    const original = awaitRoot();
    await original;
    await rename(target, join(root, "old"));
    await mkdir(target, { mode: 0o700 });
    await expect(receive(frames(), original)).rejects.toThrow();
    await expect(readFile(join(target, "manifest.ndjson"))).rejects.toMatchObject({ code: "ENOENT" });
  });
});
