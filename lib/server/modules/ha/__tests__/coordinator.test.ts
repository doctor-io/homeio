import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assembleCheckpointSet } from "../checkpoint-set";
import {
  acceptSwitchover, checkpointRetention, classifyReturn, runManualSwitchover,
  type SourcePorts, type TargetPorts,
} from "../coordinator";
import { receiveDataset, type DatasetOffer } from "../dataset-stream";
import { materializeDataset } from "../materialize";
import { inspectPeerCertificate, NodeIdentityStore, type NodeIdentity } from "../node-identity";
import { ReplicaManifest, type ManifestEntry, type ManifestScope } from "../replica-manifest";
import { ReplicationBudget } from "../resource-budget";
import { parseClusterState, type ClusterState } from "../state";
import { inspectManagedRoot } from "../storage-measure";

let root: string;
let a: NodeIdentity;
let b: NodeIdentity;
let clusterId: string;
const planDigest = "f".repeat(64);

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "homeio-ha-coordinator-"));
  a = await new NodeIdentityStore(join(root, "a")).initialize(randomUUID());
  b = await new NodeIdentityStore(join(root, "b")).initialize(randomUUID());
  clusterId = randomUUID();
});
afterAll(async () => { await rm(root, { recursive: true, force: true }); });

function statePort(initial: ClusterState) {
  let current = initial;
  return {
    load: async () => current,
    record: async (previous: ClusterState, next: ClusterState) => {
      if (previous.revision !== current.revision) throw new Error("conflict");
      current = next;
      return current;
    },
    current: () => current,
  };
}
const audit = { append: async () => undefined };
const trustOf = (identity: NodeIdentity) =>
  async () => [inspectPeerCertificate(identity.certificate, identity.nodeId)];

function pair() {
  const membership = { clusterId, generation: 2, primaryNodeId: a.nodeId, members: [a.nodeId, b.nodeId] };
  return {
    source: parseClusterState({ version: 1, nodeId: a.nodeId, revision: 1, role: "primary", membership, operation: null }),
    target: parseClusterState({ version: 1, nodeId: b.nodeId, revision: 1, role: "standby", membership, operation: null }),
  };
}

describe("manual switchover coordinator", () => {
  it("runs quiesce -> final checkpoint -> isolate -> grant -> ack -> committed", async () => {
    const { source, target } = pair();
    const sourceState = statePort(source);
    const targetState = statePort(target);
    const order: string[] = [];
    let committedDigest: string | null = null;

    const targetPorts: TargetPorts = {
      state: targetState, audit, local: b, trust: trustOf(a),
      receiveCheckpoint: async () => { throw new Error("unused"); },
      activate: async () => { order.push("activate"); },
      committedCheckpointDigest: async () => committedDigest,
    };
    const datasets = [
      { datasetId: "homeio-db", kind: "database-checkpoint" as const, consistency: "logical-dump" as const, maxSpoolBytes: 1024 },
      { datasetId: "files", kind: "files" as const, consistency: "quiesced" as const, maxSpoolBytes: 1024 },
    ];
    const sourcePorts: SourcePorts = {
      state: sourceState, audit, local: a, trust: trustOf(b),
      quiesce: async () => { order.push("quiesce"); },
      resume: async () => { order.push("resume"); },
      captureCheckpoint: async ({ scope }) => {
        order.push("capture");
        const summaries = datasets.map(d => ({
          datasetId: d.datasetId,
          summary: { digest: "c".repeat(64), entries: 2, files: 1, bytes: 16, largestFile: 16 },
        }));
        const set = assembleCheckpointSet({
          scope, homeioDatabaseDatasetId: "homeio-db",
          expectedDatasets: datasets.map(({ datasetId, kind, consistency }) => ({ datasetId, kind, consistency })),
          manifests: summaries.map(({ datasetId, summary }) => ({ scope: { ...scope, datasetId }, summary })),
        });
        committedDigest = set.digest;
        return { set, summaries, receipt: undefined as never };
      },
      serveCheckpoint: async () => { order.push("serve"); },
      deliverGrant: async (grant, signal) => {
        order.push("grant");
        return acceptSwitchover({ ports: targetPorts, grant, signal });
      },
    };
    const result = await runManualSwitchover({
      ports: sourcePorts, targetNodeId: b.nodeId, kind: "switchover", planDigest,
      previousCheckpointDigest: null, datasets, homeioDatabaseDatasetId: "homeio-db",
      signal: new AbortController().signal,
    });
    expect(order).toEqual(["quiesce", "capture", "serve", "grant", "activate"]);
    expect(result.generation).toBe(4);
    expect(sourceState.current()).toMatchObject({
      role: "quarantined", membership: { generation: 4, primaryNodeId: b.nodeId },
      operation: { stage: "committed" },
    });
    expect(targetState.current()).toMatchObject({
      role: "primary", membership: { generation: 4, primaryNodeId: b.nodeId },
    });
  });

  it("aborts and resumes when capture fails before isolation", async () => {
    const { source } = pair();
    const sourceState = statePort(source);
    let resumed = false;
    const ports: SourcePorts = {
      state: sourceState, audit, local: a, trust: trustOf(b),
      quiesce: async () => undefined,
      resume: async () => { resumed = true; },
      captureCheckpoint: async () => { throw new Error("disk full"); },
      serveCheckpoint: async () => undefined,
      deliverGrant: async () => { throw new Error("unreachable"); },
    };
    await expect(runManualSwitchover({
      ports, targetNodeId: b.nodeId, kind: "switchover", planDigest,
      previousCheckpointDigest: null,
      datasets: [{ datasetId: "homeio-db", kind: "database-checkpoint", consistency: "logical-dump", maxSpoolBytes: 1 }],
      homeioDatabaseDatasetId: "homeio-db", signal: new AbortController().signal,
    })).rejects.toThrow("disk full");
    expect(resumed).toBe(true);
    expect(sourceState.current()).toMatchObject({ role: "primary", operation: null });
  });

  it("classifies returning nodes and retention without auto-resolving divergence", () => {
    const { source, target } = pair();
    expect(classifyReturn({
      localState: source, authoritativeGeneration: 4, authoritativePrimaryNodeId: b.nodeId,
      localCommittedCheckpointDigest: "a".repeat(64), authoritativeCheckpointDigest: "b".repeat(64),
    })).toBe("divergent-preserve");
    expect(classifyReturn({
      localState: target, authoritativeGeneration: 2, authoritativePrimaryNodeId: a.nodeId,
      localCommittedCheckpointDigest: null, authoritativeCheckpointDigest: null,
    })).toBe("already-standby");
    expect(checkpointRetention({
      committedDigest: "a".repeat(64), previousDigest: "b".repeat(64), pendingDigest: null,
      candidateDigests: ["a".repeat(64), "c".repeat(64)],
    })).toEqual({ keep: ["a".repeat(64), "b".repeat(64)], eligibleForCleanup: ["c".repeat(64)] });
  });
});

describe("dataset materialization", () => {
  it("restores paths, modes and bytes from verified staged objects", async () => {
    const uid = process.getuid?.() ?? 0;
    const gid = process.getgid?.() ?? 0;
    const meta = { mode: 0o750, uid, gid, mtimeNs: "1700000000000000000" };
    const content = Buffer.from("hello ha");
    const scope: ManifestScope = {
      version: 1, clusterId: randomUUID(), sourceNodeId: randomUUID(), targetNodeId: randomUUID(),
      generation: 1, checkpointId: randomUUID(), previousCheckpointDigest: null,
      planDigest, datasetId: "files",
    };
    const entries: ManifestEntry[] = [
      { ...meta, path: "", kind: "directory" },
      { ...meta, path: "docs", kind: "directory" },
      { ...meta, mode: 0o640, path: "docs/note.txt", kind: "file", bytes: content.length,
        sha256: createHash("sha256").update(content).digest("hex") },
    ];
    const builder = new ReplicaManifest(scope);
    for (const entry of entries) builder.append(entry);
    const offer: DatasetOffer = { scope, summary: builder.finish(), maxSpoolBytes: 1024 * 1024 };
    const frame = (entry: unknown) => {
      const record = Buffer.from(JSON.stringify(entry));
      const length = Buffer.alloc(4); length.writeUInt32BE(record.length);
      return Buffer.concat([length, record]);
    };
    const stagingPath = join(root, "staging");
    const destinationPath = join(root, "materialized");
    await mkdir(stagingPath, { mode: 0o700 });
    await mkdir(destinationPath, { mode: 0o700 });
    const signal = new AbortController().signal;
    const budget = new ReplicationBudget(128 * 1024 * 1024);
    const staging = await inspectManagedRoot(stagingPath);
    await budget.run(signal, async () => undefined, gate =>
      receiveDataset({
        stream: Readable.from([frame(entries[0]), frame(entries[1]), frame(entries[2]), content, Buffer.alloc(4)]),
        directory: staging, offer, gate, signal,
      }));
    const destination = await inspectManagedRoot(destinationPath);
    const result = await budget.run(signal, async () => undefined, gate =>
      materializeDataset({
        staging, destination, scope, expectedSummary: offer.summary,
        maxSpoolBytes: offer.maxSpoolBytes, gate, signal, ownership: "require",
      }));
    expect(result.summary).toEqual(offer.summary);
    expect(await readFile(join(destinationPath, "docs/note.txt"), "utf8")).toBe("hello ha");
    expect((await stat(join(destinationPath, "docs/note.txt"))).mode & 0o777).toBe(0o640);
    expect((await stat(join(destinationPath, "docs"))).mode & 0o777).toBe(0o750);
    // Non-empty destination is refused.
    await expect(budget.run(signal, async () => undefined, gate =>
      materializeDataset({
        staging, destination, scope, expectedSummary: offer.summary,
        maxSpoolBytes: offer.maxSpoolBytes, gate, signal, ownership: "require",
      }))).rejects.toThrow();
  });
});
