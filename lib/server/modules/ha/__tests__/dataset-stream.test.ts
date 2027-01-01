import { randomUUID, createHash } from "node:crypto";
import { mkdtemp, readFile, rm, mkdir, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ReplicaManifest, type ManifestScope, type ManifestEntry } from "../replica-manifest";
import {
  receiveDataset, sendDataset, type DatasetOffer, type DatasetTransferStats,
} from "../dataset-stream";
import { inspectManagedRoot } from "../storage-measure";
import { consumeSourceInventory } from "../source-inventory";
import { runHaInventory } from "@/lib/server/platform/ha-inventory";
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

describe("HA incremental dataset transfer", () => {
  const sha = (value: string) => createHash("sha256").update(value).digest("hex");
  const fileEntry = (path: string, value: string): ManifestEntry => ({
    ...meta, path, kind: "file", bytes: Buffer.byteLength(value), sha256: sha(value),
  });
  const tag = (value: number) => {
    const buffer = Buffer.alloc(4);
    buffer.writeUInt32BE(value);
    return buffer;
  };
  // Previous checkpoint: "changed" held old bytes, "unchanged" is identical.
  const previousEntries: ManifestEntry[] = [
    { ...meta, path: "", kind: "directory" },
    fileEntry("changed", "old-content"),
    fileEntry("unchanged", "sample"),
  ];
  const nextEntries: ManifestEntry[] = [
    { ...meta, path: "", kind: "directory" },
    fileEntry("changed", "new-content"),
    fileEntry("unchanged", "sample"),
  ];
  function offerFor(list: ManifestEntry[]): DatasetOffer {
    const nextScope = { ...scope, checkpointId: randomUUID() };
    const nextBuilder = new ReplicaManifest(nextScope);
    for (const entry of list) nextBuilder.append(entry);
    return { scope: nextScope, summary: nextBuilder.finish(), maxSpoolBytes: 1024 * 1024 };
  }
  async function previousStaging(objectBytes = "sample") {
    const dir = join(root, "previous");
    await mkdir(dir, { mode: 0o700 });
    const prevBuilder = new ReplicaManifest({ ...scope, checkpointId: randomUUID() });
    const descriptors = previousEntries.map(entry => prevBuilder.append(entry));
    prevBuilder.finish();
    await writeFile(join(dir, "manifest.ndjson"),
      previousEntries.map(entry => JSON.stringify(entry)).join("\n") + "\n", { mode: 0o600 });
    const unchanged = descriptors[2]!;
    await writeFile(join(dir, `file-${unchanged.id}`), objectBytes, { mode: 0o600 });
    return { root: await inspectManagedRoot(dir), unchangedId: unchanged.id };
  }
  async function receiveIncremental(
    chunks: Buffer[], previous: Awaited<ReturnType<typeof inspectManagedRoot>>,
    nextOffer: DatasetOffer, stats: { value?: DatasetTransferStats } = {},
  ) {
    const signal = new AbortController().signal;
    const directory = await inspectManagedRoot(target);
    return new ReplicationBudget(128 * 1024 * 1024).run(signal, async () => {}, gate =>
      receiveDataset({
        stream: Readable.from(chunks), directory, offer: nextOffer, gate, signal,
        previousDirectory: previous, onStats: value => { stats.value = value; },
      }));
  }
  const incrementalFrames = () => [
    frame(nextEntries[0]),
    frame(nextEntries[1]), tag(1), Buffer.from("new-content"),
    frame(nextEntries[2]), tag(0),
    Buffer.alloc(4),
  ];

  it("reuses unchanged bytes from the previous checkpoint without sending them", async () => {
    const previous = await previousStaging();
    const stats: { value?: DatasetTransferStats } = {};
    const nextOffer = offerFor(nextEntries);
    expect(await receiveIncremental(incrementalFrames(), previous.root, nextOffer, stats))
      .toEqual(nextOffer.summary);
    expect(stats.value).toEqual({
      reusedFiles: 1, reusedBytes: 6, transferredFiles: 1, transferredBytes: 11,
    });
    expect(await readFile(join(target, `file-${previous.unchangedId}`), "utf8")).toBe("sample");
    expect(await readFile(join(target, "manifest.ndjson"), "utf8"))
      .toContain('"path":"unchanged"');
  });

  it("fails closed on a corrupt or missing previous object/manifest", async () => {
    const nextOffer = offerFor(nextEntries);
    const corrupt = await previousStaging("tamper");
    await expect(receiveIncremental(incrementalFrames(), corrupt.root, nextOffer))
      .rejects.toThrow();
    await expect(readFile(join(target, "manifest.ndjson")))
      .rejects.toMatchObject({ code: "ENOENT" });

    await rm(join(root, "previous", "manifest.ndjson"));
    await rm(target, { recursive: true }); await mkdir(target, { mode: 0o700 });
    await expect(receiveIncremental(incrementalFrames(), corrupt.root, nextOffer))
      .rejects.toThrow();
    await expect(readFile(join(target, "manifest.ndjson")))
      .rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects a reuse tag the previous manifest does not support", async () => {
    const previous = await previousStaging();
    const nextOffer = offerFor(nextEntries);
    // Claim "changed" is reusable even though its content differs.
    const lying = [
      frame(nextEntries[0]),
      frame(nextEntries[1]), tag(0),
      frame(nextEntries[2]), tag(0),
      Buffer.alloc(4),
    ];
    await expect(receiveIncremental(lying, previous.root, nextOffer)).rejects.toThrow();
    await expect(readFile(join(target, "manifest.ndjson")))
      .rejects.toMatchObject({ code: "ENOENT" });
  });

  it("sender omits unchanged file bytes in incremental mode", async () => {
    const source = join(root, "source");
    const spoolPath = join(root, "spool");
    await mkdir(source, { mode: 0o700 });
    await mkdir(spoolPath, { mode: 0o700 });
    await writeFile(join(source, "changed"), "new-content");
    await writeFile(join(source, "unchanged"), "sample");
    const sourceRoot = await inspectManagedRoot(source);
    const spool = await inspectManagedRoot(spoolPath);
    const signal = new AbortController().signal;
    const limits = {
      entries: 100, spoolBytes: 1024 * 1024,
      bytesPerSecond: 128 * 1024 * 1024, children: 100, reserveBytes: 0,
    };
    await runHaInventory(sourceRoot, spool, limits, signal);
    const nextScope = { ...scope, checkpointId: randomUUID() };
    const summary = await consumeSourceInventory({
      spool, scope: nextScope, signal, maxSpoolBytes: limits.spoolBytes,
    });
    const previousManifest = Buffer.from(
      previousEntries.map(entry => JSON.stringify(entry)).join("\n") + "\n");
    const written: Buffer[] = [];
    const stats: { value?: DatasetTransferStats } = {};
    await new ReplicationBudget(128 * 1024 * 1024).run(signal, async () => {}, gate =>
      sendDataset({
        root: sourceRoot, spool,
        offer: { scope: nextScope, summary, maxSpoolBytes: limits.spoolBytes },
        gate, signal,
        previousManifest: Readable.from([previousManifest]),
        onStats: value => { stats.value = value; },
        write: async bytes => { written.push(Buffer.from(bytes)); },
      }));
    const stream = Buffer.concat(written);
    expect(stream.includes(Buffer.from("new-content"))).toBe(true);
    // The unchanged file's bytes must not cross the wire. (Its manifest
    // record still does; "sample" appears nowhere in that record.)
    expect(stream.includes(Buffer.from("sample"))).toBe(false);
    expect(stats.value).toEqual({
      reusedFiles: 1, reusedBytes: 6, transferredFiles: 1, transferredBytes: 11,
    });
  });
});
