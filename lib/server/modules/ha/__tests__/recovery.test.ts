import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { waitForStoreOperation } from "../adapters";
import { assembleCheckpointSet } from "../checkpoint-set";
import {
  acceptSwitchover, resumeManualSwitchover, runManualSwitchover,
  type SourcePorts, type TargetPorts,
} from "../coordinator";
import { inspectPeerCertificate, NodeIdentityStore, type NodeIdentity } from "../node-identity";
import { parseClusterState, type ClusterState } from "../state";

let root: string;
let a: NodeIdentity;
let b: NodeIdentity;
const planDigest = "f".repeat(64);

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "homeio-ha-recovery-"));
  a = await new NodeIdentityStore(join(root, "a")).initialize(randomUUID());
  b = await new NodeIdentityStore(join(root, "b")).initialize(randomUUID());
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

describe("post-isolation recovery", () => {
  it("completes the handoff on retry instead of staying quarantined", async () => {
    const clusterId = randomUUID();
    const membership = { clusterId, generation: 2, primaryNodeId: a.nodeId, members: [a.nodeId, b.nodeId] };
    const sourceState = statePort(parseClusterState({
      version: 1, nodeId: a.nodeId, revision: 1, role: "primary", membership, operation: null,
    }));
    const targetState = statePort(parseClusterState({
      version: 1, nodeId: b.nodeId, revision: 1, role: "standby", membership, operation: null,
    }));
    let committedDigest: string | null = null;
    let grantAttempts = 0;
    const datasets = [
      { datasetId: "homeio-db", kind: "database-checkpoint" as const, consistency: "logical-dump" as const, maxSpoolBytes: 1024 },
    ];
    const targetPorts: TargetPorts = {
      state: targetState, audit, local: b, trust: trustOf(a),
      receiveCheckpoint: async () => { throw new Error("unused"); },
      activate: async () => undefined,
      committedCheckpointDigest: async () => committedDigest,
    };
    const sourcePorts: SourcePorts = {
      state: sourceState, audit, local: a, trust: trustOf(b),
      quiesce: async () => undefined,
      resume: async () => { throw new Error("must not resume after isolation"); },
      captureCheckpoint: async ({ scope }) => {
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
      serveCheckpoint: async () => undefined,
      peerCheckpointDigest: async () => committedDigest,
      deliverGrant: async (grant, signal) => {
        grantAttempts += 1;
        if (grantAttempts === 1) throw new Error("target unreachable after isolation");
        return acceptSwitchover({ ports: targetPorts, grant, signal });
      },
    };
    await expect(runManualSwitchover({
      ports: sourcePorts, targetNodeId: b.nodeId, kind: "switchover", planDigest,
      previousCheckpointDigest: null, datasets, homeioDatabaseDatasetId: "homeio-db",
      signal: new AbortController().signal,
    })).rejects.toThrow("target unreachable");
    expect(sourceState.current().operation?.stage).toBe("checkpointed");
    expect(targetState.current().role).toBe("standby");

    const result = await resumeManualSwitchover({
      ports: sourcePorts, signal: new AbortController().signal,
    });
    expect(result.checkpointDigest).toBe(committedDigest);
    expect(sourceState.current()).toMatchObject({
      role: "quarantined", operation: { stage: "committed" },
    });
    expect(targetState.current().role).toBe("primary");
  });
});

describe("waitForStoreOperation (quiesce must not return on queue)", () => {
  it("polls until success", async () => {
    const statuses = ["queued", "running", "running", "success"];
    let calls = 0;
    await waitForStoreOperation("op", async () => ({ status: statuses[calls++]! }),
      { pollMs: 1, timeoutMs: 5_000 });
    expect(calls).toBe(4);
  });
  it("fails closed on error and on timeout", async () => {
    await expect(waitForStoreOperation("op", async () => ({ status: "error" }),
      { pollMs: 1 })).rejects.toThrow();
    await expect(waitForStoreOperation("op", async () => ({ status: "running" }),
      { pollMs: 1, timeoutMs: 5 })).rejects.toThrow();
    await expect(waitForStoreOperation("op", async () => null,
      { pollMs: 1 })).rejects.toThrow();
  });
});
