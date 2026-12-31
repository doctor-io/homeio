import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { NodeIdentityStore, inspectPeerCertificate, type NodeIdentity, type PeerCertificate } from "../node-identity";
import { markerForState } from "../enrollment-marker";
import { type ClusterState, parseClusterState } from "../state";
import { type OperationalStatusContext } from "../operational-status";
import { type ManifestScope } from "../replica-manifest";
import { assembleCheckpointSet } from "../checkpoint-set";
import { createCheckpointReceipt } from "../checkpoint-receipt";
import { type DatasetOffer } from "../dataset-stream";
import { startReplicaDatasetListener, fetchReplicaDataset } from "../replica-transport";
import { inspectManagedRoot } from "../storage-measure";
import { consumeSourceInventory } from "../source-inventory";
import { runHaInventory } from "@/lib/server/platform/ha-inventory";
import { ReplicationBudget } from "../resource-budget";

let certRoot: string, root: string, a: NodeIdentity, b: NodeIdentity;
let primary: ClusterState, standby: ClusterState;
let primaryTrust: PeerCertificate[], standbyTrust: PeerCertificate[];
let source: OperationalStatusContext, target: OperationalStatusContext;
type Root = Awaited<ReturnType<typeof inspectManagedRoot>>;
let src: Root, spool: Root, dst: Root, offer: DatasetOffer;
let close: (() => Promise<void>) | undefined;
const data = Buffer.alloc(600 * 1024, 7);
const signal = () => new AbortController().signal;
const budget = () => new ReplicationBudget(128 * 1024 * 1024);
const limits = { entries: 100, spoolBytes: 1024 * 1024, bytesPerSecond: 128 * 1024 * 1024, children: 100, reserveBytes: 0 };
const expected = { planDigest: "b".repeat(64), previousCheckpointDigest: null };

async function port() {
  const server = createServer();
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("test socket");
  await new Promise<void>(resolve => server.close(() => resolve()));
  return address.port;
}
beforeAll(async () => {
  certRoot = await mkdtemp(join(tmpdir(), "homeio-ha-transport-certs-"));
  a = await new NodeIdentityStore(join(certRoot, "a")).initialize(randomUUID());
  b = await new NodeIdentityStore(join(certRoot, "b")).initialize(randomUUID());
});
afterAll(async () => { await rm(certRoot, { recursive: true, force: true }); });
beforeEach(async () => {
  close = undefined;
  root = await mkdtemp(join(tmpdir(), "homeio-ha-transport-"));
  for (const dir of ["src", "manifest", "target"]) await mkdir(join(root, dir), { mode: 0o700 });
  await mkdir(join(root, "src", "nested"));
  await writeFile(join(root, "src", "nested", "data"), data);
  await writeFile(join(root, "src", "empty"), "");
  src = await inspectManagedRoot(join(root, "src"));
  spool = await inspectManagedRoot(join(root, "manifest"));
  dst = await inspectManagedRoot(join(root, "target"));
  const membership = { clusterId: randomUUID(), generation: 2, primaryNodeId: a.nodeId, members: [a.nodeId, b.nodeId] };
  primary = parseClusterState({ version: 1, nodeId: a.nodeId, revision: 1, role: "primary", membership, operation: null });
  standby = parseClusterState({ ...primary, nodeId: b.nodeId, role: "standby" });
  primaryTrust = [inspectPeerCertificate(b.certificate, b.nodeId)];
  standbyTrust = [inspectPeerCertificate(a.certificate, a.nodeId)];
  source = { local: a, pairing: { activeTrust: async () => primaryTrust }, loadState: async () => primary, loadMarker: async () => markerForState(primary) };
  target = { local: b, pairing: { activeTrust: async () => standbyTrust }, loadState: async () => standby, loadMarker: async () => markerForState(standby) };
  const scope: ManifestScope = { version: 1, clusterId: membership.clusterId, generation: 2, sourceNodeId: a.nodeId, targetNodeId: b.nodeId,
    checkpointId: randomUUID(), ...expected, datasetId: "files" };
  await runHaInventory(src, spool, limits, signal());
  const summary = await consumeSourceInventory({ spool, scope, signal: signal(), maxSpoolBytes: limits.spoolBytes });
  offer = { scope, summary, maxSpoolBytes: limits.spoolBytes };
});
afterEach(async () => { await close?.(); await rm(root, { recursive: true, force: true }); });

async function setup() {
  const { datasetId: _dataset, ...scope } = offer.scope;
  // Second synthetic manifest represents a separately validated DB dump in
  // the receipt. This transport test does not exercise actual PostgreSQL.
  const db = { scope: { ...scope, datasetId: "db" }, summary: {
    digest: "c".repeat(64), entries: 2, files: 1, bytes: 16, largestFile: 16,
  } };
  const set = assembleCheckpointSet({ scope, homeioDatabaseDatasetId: "db", expectedDatasets: [
    { datasetId: "files", kind: "files", consistency: "quiesced" },
    { datasetId: "db", kind: "database-checkpoint", consistency: "logical-dump" },
  ], manifests: [{ scope: offer.scope, summary: offer.summary }, db] });
  const receipt = await createCheckpointReceipt(source, set, expected.planDigest);
  const endpoint = { host: "127.0.0.1", port: await port() };
  close = (await startReplicaDatasetListener({ ...source, endpoint, root: src, spool, offer, budget: budget(), signal: signal() })).close;
  return { ...target, endpoint, directory: dst, offer, budget: budget(), receipt, expected, signal: signal(), checkCapacity: async () => {} };
}

describe("HA private authenticated dataset transport", () => {
  it("moves real source bytes and a canonical manifest over pinned mTLS", async () => {
    const options = await setup();
    expect(await fetchReplicaDataset(options)).toEqual(offer.summary);
    const actual = await consumeSourceInventory({ spool: dst, scope: offer.scope, maxSpoolBytes: offer.maxSpoolBytes, signal: signal(),
      onEntry: async (entry, descriptor) => {
        if (!descriptor) return;
        expect(await readFile(join(dst.path, "file-" + descriptor.id))).toEqual(entry.path === "empty" ? Buffer.alloc(0) : data);
      },
    });
    expect(actual).toEqual(offer.summary);
  });

  it("rejects revoked target trust and never publishes a target manifest", async () => {
    const options = await setup();
    primaryTrust = [];
    await expect(fetchReplicaDataset(options)).rejects.toMatchObject({ code: "conflict" });
    await expect(readFile(join(dst.path, "manifest.ndjson"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects an altered offer, receipt plan or changed source", async () => {
    const options = await setup();
    await expect(fetchReplicaDataset({ ...options, offer: { ...offer, maxSpoolBytes: offer.maxSpoolBytes - 1 } })).rejects.toThrow();
    await expect(fetchReplicaDataset({ ...options, expected: { ...expected, planDigest: "a".repeat(64) } })).rejects.toThrow();
    await writeFile(join(src.path, "nested", "data"), "changed");
    await expect(fetchReplicaDataset(options)).rejects.toThrow();
    await expect(readFile(join(dst.path, "manifest.ndjson"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("fails without publishing when the receiver capacity gate rejects", async () => {
    const options = await setup();
    await expect(fetchReplicaDataset({ ...options, checkCapacity: async () => { throw new Error("space"); } })).rejects.toThrow();
    await expect(readFile(join(dst.path, "manifest.ndjson"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("reuses unchanged bytes from the previous checkpoint over mTLS", async () => {
    const options = await setup();
    // First checkpoint: full transfer into dst, which becomes the previous
    // verified staging for the next fetch.
    expect(await fetchReplicaDataset(options)).toEqual(offer.summary);
    const nextPath = join(root, "target-next");
    await mkdir(nextPath, { mode: 0o700 });
    const next = await inspectManagedRoot(nextPath);
    let stats: { reusedBytes: number; transferredBytes: number } | undefined;
    expect(await fetchReplicaDataset({
      ...options, directory: next, budget: budget(), signal: signal(),
      previousDirectory: dst,
      onStats: value => { stats = value; },
    })).toEqual(offer.summary);
    // Nothing changed, so no file bytes crossed the network again.
    expect(stats?.reusedBytes).toBe(offer.summary.bytes);
    expect(stats?.transferredBytes).toBe(0);
    const actual = await consumeSourceInventory({
      spool: next, scope: offer.scope, maxSpoolBytes: offer.maxSpoolBytes, signal: signal(),
      onEntry: async (entry, descriptor) => {
        if (!descriptor) return;
        expect(await readFile(join(next.path, "file-" + descriptor.id)))
          .toEqual(entry.path === "empty" ? Buffer.alloc(0) : data);
      },
    });
    expect(actual).toEqual(offer.summary);
  });

  it("fails closed when a previous checkpoint object is corrupt", async () => {
    const options = await setup();
    expect(await fetchReplicaDataset(options)).toEqual(offer.summary);
    // Tamper with the large staged object, same size.
    const { readdir } = await import("node:fs/promises");
    const objects = (await readdir(dst.path)).filter(name => name.startsWith("file-"));
    for (const object of objects) {
      const bytes = await readFile(join(dst.path, object));
      if (bytes.length) await writeFile(join(dst.path, object), Buffer.alloc(bytes.length, 9));
    }
    const nextPath = join(root, "target-next");
    await mkdir(nextPath, { mode: 0o700 });
    const next = await inspectManagedRoot(nextPath);
    await expect(fetchReplicaDataset({
      ...options, directory: next, budget: budget(), signal: signal(),
      previousDirectory: dst,
    })).rejects.toThrow();
    await expect(readFile(join(nextPath, "manifest.ndjson")))
      .rejects.toMatchObject({ code: "ENOENT" });
  });
});
