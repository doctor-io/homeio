import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { activateStagedDatabase } from "../activation";
import { assembleCheckpointSet } from "../checkpoint-set";
import { ReplicaCheckpointJournal } from "../checkpoint-journal";
import { parseHaConfig } from "../config";
import {
  acceptSwitchover, nextReplicationDelayMs, runManualSwitchover, runReplication, startReplicationScheduler,
  type SourcePorts, type TargetPorts,
} from "../coordinator";
import { receiveDataset, type DatasetOffer } from "../dataset-stream";
import { acceptHandoff, createHandoffGrant } from "../handoff";
import { advanceManualTransfer, prepareManualTransfer } from "../manual-transfer";
import { materializeDataset } from "../materialize";
import { inspectPeerCertificate, NodeIdentityStore, type NodeIdentity } from "../node-identity";
import { ReplicaManifest, type ManifestEntry, type ManifestScope } from "../replica-manifest";
import { ReplicationBudget } from "../resource-budget";
import { parseClusterState, validateSuccessor, type ClusterState } from "../state";
import { startupDisposition } from "../startup-policy";
import { inspectManagedRoot } from "../storage-measure";

let root: string;
let a: NodeIdentity;
let b: NodeIdentity;
let clusterId: string;
const planDigest = "f".repeat(64);
const audit = { append: async () => undefined };
const trustOf = (identity: NodeIdentity) =>
  async () => [inspectPeerCertificate(identity.certificate, identity.nodeId)];

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "homeio-ha-fault-"));
  a = await new NodeIdentityStore(join(root, "a")).initialize(randomUUID());
  b = await new NodeIdentityStore(join(root, "b")).initialize(randomUUID());
  clusterId = randomUUID();
});
afterAll(async () => { await rm(root, { recursive: true, force: true }); });

function pair() {
  const membership = { clusterId, generation: 2, primaryNodeId: a.nodeId, members: [a.nodeId, b.nodeId] };
  return {
    source: parseClusterState({ version: 1, nodeId: a.nodeId, revision: 1, role: "primary", membership, operation: null }),
    target: parseClusterState({ version: 1, nodeId: b.nodeId, revision: 1, role: "standby", membership, operation: null }),
  };
}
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
const datasets = [{ datasetId: "homeio-db", kind: "database-checkpoint" as const,
  consistency: "logical-dump" as const, maxSpoolBytes: 1024 }];
function captureOk() {
  return async ({ scope }: { scope: Parameters<typeof assembleCheckpointSet>[0]["scope"] }) => {
    const summaries = [{ datasetId: "homeio-db",
      summary: { digest: "c".repeat(64), entries: 2, files: 1, bytes: 16, largestFile: 16 } }];
    const set = assembleCheckpointSet({
      scope, homeioDatabaseDatasetId: "homeio-db",
      expectedDatasets: datasets.map(({ datasetId, kind, consistency }) => ({ datasetId, kind, consistency })),
      manifests: summaries.map(({ datasetId, summary }) => ({ scope: { ...scope, datasetId }, summary })),
    });
    return { set, summaries, receipt: undefined as never };
  };
}

describe("fault injection: handoff stages", () => {
  it("crash at every stage blocks shared writes; only prepared can abort", () => {
    const { source } = pair();
    const prepared = prepareManualTransfer(source, b.nodeId, "switchover");
    const id = prepared.operation!.id;
    const isolated = advanceManualTransfer(prepared, { type: "isolation-recorded", operationId: id });
    const checkpointed = advanceManualTransfer(isolated,
      { type: "checkpoint-recorded", operationId: id, digest: "a".repeat(64) });
    const committed = advanceManualTransfer(checkpointed, { type: "handoff-recorded", operationId: id });
    for (const state of [prepared, isolated, checkpointed, committed]) {
      const marker = { version: 1, nodeId: state.nodeId, clusterId,
        revision: state.revision, generation: state.membership!.generation };
      expect(startupDisposition(true, state, marker).sharedWrites).toBe(false);
    }
    // Dual-primary attempt: standby cannot jump straight to primary.
    const { target } = pair();
    expect(() => validateSuccessor(target, {
      ...target, revision: target.revision + 1, role: "primary",
      membership: { ...target.membership, generation: 4, primaryNodeId: b.nodeId },
    })).toThrow();
    // Grant replay after acceptance fails (no longer standby).
    const grant = createHandoffGrant({ state: checkpointed, local: a,
      trust: [inspectPeerCertificate(b.certificate, b.nodeId)] });
    const accepted = acceptHandoff({ grant, state: target, local: b,
      trust: [inspectPeerCertificate(a.certificate, a.nodeId)],
      committedCheckpointDigest: "a".repeat(64) });
    expect(() => acceptHandoff({ grant, state: accepted, local: b,
      trust: [inspectPeerCertificate(a.certificate, a.nodeId)],
      committedCheckpointDigest: "a".repeat(64) })).toThrow();
    // Clock skew: grant issued far in the future is rejected.
    const future = { ...grant, payload: { ...grant.payload,
      issuedAt: Date.now() + 3_600_000, expiresAt: Date.now() + 3_900_000 } };
    expect(() => acceptHandoff({ grant: future, state: target, local: b,
      trust: [inspectPeerCertificate(a.certificate, a.nodeId)],
      committedCheckpointDigest: "a".repeat(64) })).toThrow();
  });

  it("serve failure (disk full / network) aborts pre-isolation and resumes", async () => {
    const { source } = pair();
    const sourceState = statePort(source);
    let resumed = false;
    const ports: SourcePorts = {
      state: sourceState, audit, local: a, trust: trustOf(b),
      quiesce: async () => undefined,
      resume: async () => { resumed = true; },
      captureCheckpoint: captureOk() as SourcePorts["captureCheckpoint"],
      serveCheckpoint: async () => { throw new Error("ENOSPC"); },
      deliverGrant: async () => { throw new Error("unreachable"); },
    };
    await expect(runManualSwitchover({
      ports, targetNodeId: b.nodeId, kind: "switchover", planDigest,
      previousCheckpointDigest: null, datasets, homeioDatabaseDatasetId: "homeio-db",
      signal: new AbortController().signal,
    })).rejects.toThrow("ENOSPC");
    expect(resumed).toBe(true);
    expect(sourceState.current()).toMatchObject({ role: "primary", operation: null });
  });

  it("never resumes workloads when durable pre-isolation abort fails", async () => {
    const { source } = pair();
    const sourceState = statePort(source);
    let resumed = false;
    const ports: SourcePorts = {
      state: { ...sourceState, record: async (previous, next) => {
        if (previous.operation?.stage === "prepared" && next.operation === null) throw new Error("disk failure");
        return sourceState.record(previous, next);
      } },
      audit, local: a, trust: trustOf(b),
      quiesce: async () => undefined,
      resume: async () => { resumed = true; },
      captureCheckpoint: captureOk() as SourcePorts["captureCheckpoint"],
      serveCheckpoint: async () => { throw new Error("ENOSPC"); },
      deliverGrant: async () => { throw new Error("unreachable"); },
    };
    await expect(runManualSwitchover({
      ports, targetNodeId: b.nodeId, kind: "switchover", planDigest,
      previousCheckpointDigest: null, datasets, homeioDatabaseDatasetId: "homeio-db",
      signal: new AbortController().signal,
    })).rejects.toThrow("ENOSPC");
    expect(resumed).toBe(false);
    expect(sourceState.current().operation?.stage).toBe("prepared");
  });

  it("grant delivery failure after isolation stays quarantined, never resumes", async () => {
    const { source, target } = pair();
    const sourceState = statePort(source);
    let resumed = false;
    const ports: SourcePorts = {
      state: sourceState, audit, local: a, trust: trustOf(b),
      quiesce: async () => undefined,
      resume: async () => { resumed = true; },
      captureCheckpoint: captureOk() as SourcePorts["captureCheckpoint"],
      serveCheckpoint: async () => undefined,
      deliverGrant: async () => { throw new Error("connection reset"); },
    };
    void target;
    await expect(runManualSwitchover({
      ports, targetNodeId: b.nodeId, kind: "switchover", planDigest,
      previousCheckpointDigest: null, datasets, homeioDatabaseDatasetId: "homeio-db",
      signal: new AbortController().signal,
    })).rejects.toThrow("connection reset");
    expect(resumed).toBe(false);
    expect(sourceState.current()).toMatchObject({
      role: "quarantined", operation: { stage: "checkpointed" },
    });
  });

  it("activation failure after promotion leaves target primary, not standby", async () => {
    const { source, target } = pair();
    const prepared = prepareManualTransfer(source, b.nodeId, "switchover");
    const id = prepared.operation!.id;
    const isolated = advanceManualTransfer(prepared, { type: "isolation-recorded", operationId: id });
    const checkpointed = advanceManualTransfer(isolated,
      { type: "checkpoint-recorded", operationId: id, digest: "a".repeat(64) });
    const grant = createHandoffGrant({ state: checkpointed, local: a,
      trust: [inspectPeerCertificate(b.certificate, b.nodeId)] });
    const targetState = statePort(target);
    const ports: TargetPorts = {
      state: targetState, audit, local: b, trust: trustOf(a),
      receiveCheckpoint: async () => { throw new Error("unused"); },
      activate: async () => { throw new Error("app failed to start"); },
      committedCheckpointDigest: async () => "a".repeat(64),
    };
    await expect(acceptSwitchover({
      ports, grant, signal: new AbortController().signal,
    })).rejects.toThrow("app failed to start");
    expect(targetState.current()).toMatchObject({ role: "primary" });
  });

  it("concurrent operations are rejected as busy", async () => {
    const { source } = pair();
    const sourceState = statePort(source);
    let release: (() => void) | undefined;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const ports: SourcePorts = {
      state: sourceState, audit, local: a, trust: trustOf(b),
      quiesce: async () => undefined, resume: async () => undefined,
      captureCheckpoint: (async (input: never) => { await gate; return captureOk()(input); }) as SourcePorts["captureCheckpoint"],
      serveCheckpoint: async () => undefined,
      deliverGrant: async () => { throw new Error("unreachable"); },
    };
    const first = runReplication({
      ports, targetNodeId: b.nodeId, planDigest, previousCheckpointDigest: null,
      datasets, homeioDatabaseDatasetId: "homeio-db", signal: new AbortController().signal,
    });
    await expect(runReplication({
      ports, targetNodeId: b.nodeId, planDigest, previousCheckpointDigest: null,
      datasets, homeioDatabaseDatasetId: "homeio-db", signal: new AbortController().signal,
    })).rejects.toThrow("busy");
    release?.();
    await expect(first).resolves.toMatchObject({ bytes: 16 });
  });
});

describe("fault injection: data integrity", () => {
  it("tampered staged file and summary mismatch block materialization", async () => {
    const uid = process.getuid?.() ?? 0;
    const gid = process.getgid?.() ?? 0;
    const meta = { mode: 0o700, uid, gid, mtimeNs: "0" };
    const content = Buffer.from("payload");
    const scope: ManifestScope = {
      version: 1, clusterId: randomUUID(), sourceNodeId: randomUUID(), targetNodeId: randomUUID(),
      generation: 1, checkpointId: randomUUID(), previousCheckpointDigest: null,
      planDigest, datasetId: "files",
    };
    const entries: ManifestEntry[] = [
      { ...meta, path: "", kind: "directory" },
      { ...meta, path: "f.txt", kind: "file", bytes: content.length,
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
    const stagingPath = join(root, "fault-staging");
    const destinationPath = join(root, "fault-dest");
    await mkdir(stagingPath, { mode: 0o700 });
    await mkdir(destinationPath, { mode: 0o700 });
    const signal = new AbortController().signal;
    const budget = new ReplicationBudget(128 * 1024 * 1024);
    const staging = await inspectManagedRoot(stagingPath);
    await budget.run(signal, async () => undefined, gate =>
      receiveDataset({
        stream: Readable.from([frame(entries[0]), frame(entries[1]), content, Buffer.alloc(4)]),
        directory: staging, offer, gate, signal,
      }));
    // Tamper with the staged object (same size).
    const { readdir } = await import("node:fs/promises");
    const object = (await readdir(stagingPath)).find(name => name.startsWith("file-"))!;
    await writeFile(join(stagingPath, object), Buffer.from("payloae"), { mode: 0o600 });
    const destination = await inspectManagedRoot(destinationPath);
    await expect(budget.run(signal, async () => undefined, gate =>
      materializeDataset({
        staging, destination, scope, expectedSummary: offer.summary,
        maxSpoolBytes: offer.maxSpoolBytes, gate, signal, ownership: "current-user",
      }))).rejects.toThrow();
  });

  it("journal discard/replay rules hold", async () => {
    const journal = new ReplicaCheckpointJournal(join(root, "fault-journal"), {
      clusterId, targetNodeId: b.nodeId,
    });
    let ledger = await journal.initialize();
    const scope = {
      version: 1 as const, clusterId, generation: 2, sourceNodeId: a.nodeId,
      targetNodeId: b.nodeId, checkpointId: randomUUID(),
      previousCheckpointDigest: null, planDigest,
    };
    const set = assembleCheckpointSet({
      scope, homeioDatabaseDatasetId: "homeio-db",
      expectedDatasets: datasets.map(({ datasetId, kind, consistency }) => ({ datasetId, kind, consistency })),
      manifests: [{ scope: { ...scope, datasetId: "homeio-db" },
        summary: { digest: "c".repeat(64), entries: 2, files: 1, bytes: 16, largestFile: 16 } }],
    });
    ledger = await journal.begin(ledger.revision, {
      set, sourceReceiptDigest: "d".repeat(64), layoutDigest: "e".repeat(64),
    });
    await expect(journal.commit(ledger.revision, set.digest, "f".repeat(64))).rejects.toThrow();
    ledger = await journal.discardPending(ledger.revision, set.digest);
    expect(ledger.pending).toBeNull();
    await expect(journal.discardPending(ledger.revision, set.digest)).rejects.toThrow();
  });

  it("config rejects public endpoints, overlaps and automatic failover", () => {
    const base = {
      version: 1, peerEndpoint: { host: "192.168.1.20", port: 47821 },
      peerNodeId: randomUUID(),
      datasets: [{ datasetId: "homeio-db", kind: "database-checkpoint",
        consistency: "logical-dump", maxSpoolBytes: 1024 }],
      sourceRoots: {}, stagingRoots: { "homeio-db": "/srv/ha-stage/db" },
      planDigest, layoutDigest: "e".repeat(64), maxBundleBytes: 1024,
      replicationIntervalMinutes: null, automaticFailover: false,
    };
    expect(parseHaConfig(base).peerEndpoint.host).toBe("192.168.1.20");
    expect(() => parseHaConfig({ ...base, peerEndpoint: { host: "192.168.1.20", port: 65535 } })).toThrow();
    expect(() => parseHaConfig({ ...base, sourceRoots: { extra: "/srv/ha-stage/./db" } })).toThrow();
    expect(() => parseHaConfig({ ...base, peerEndpoint: { host: "8.8.8.8", port: 47821 } })).toThrow();
    expect(() => parseHaConfig({ ...base, automaticFailover: true })).toThrow();
    expect(() => parseHaConfig({ ...base,
      stagingRoots: { "homeio-db": "/srv/ha-stage/db", files: "/srv/ha-stage" },
      datasets: [...base.datasets, { datasetId: "files", kind: "files",
        consistency: "quiesced", maxSpoolBytes: 1024 }],
      sourceRoots: { files: "/srv/files" },
    })).toThrow();
  });

  it("DB activation preserves old database and rolls back rename on failure", async () => {
    const checkpointId = randomUUID();
    const stage = `homeio_ha_stage_${checkpointId.replaceAll("-", "")}`;
    const calls: string[] = [];
    let failStageRename = true;
    const query = async (sql: string) => {
      calls.push(sql);
      if (sql.includes("pg_database")) {
        return { rows: [{ name: "home_server" }, { name: stage }] };
      }
      if (sql.startsWith(`ALTER DATABASE "${stage}" RENAME TO`) && failStageRename) {
        failStageRename = false;
        throw new Error("rename failed");
      }
      return { rows: [] };
    };
    await expect(activateStagedDatabase({
      query, checkpointId, productionDatabase: "home_server",
      verifiedMarkerCheckpointId: checkpointId,
    })).rejects.toThrow("rename failed");
    expect(calls).toContain("ROLLBACK");
    expect(calls).not.toContain('ALTER DATABASE "home_server" ALLOW_CONNECTIONS true');
    const result = await activateStagedDatabase({
      query: async (sql: string) => sql.includes("pg_database")
        ? { rows: [{ name: "home_server" }, { name: stage }] } : { rows: [] },
      checkpointId, productionDatabase: "home_server",
      verifiedMarkerCheckpointId: checkpointId,
    });
    expect(result.preservedDatabase).toContain("home_server_pre_ha_");
    await expect(activateStagedDatabase({
      query, checkpointId, productionDatabase: "home_server",
      verifiedMarkerCheckpointId: randomUUID(),
    })).rejects.toThrow();
  });

  it("scheduler spacing never bursts back-to-back after a long copy", () => {
    const minute = 60_000;
    // 50s copy on a 1-minute interval: next copy 10s after start+1min.
    expect(nextReplicationDelayMs({
      startedAtMs: 0, finishedAtMs: 50_000, intervalMinutes: 1,
    })).toBe(10_000);
    // Copy overruns its interval: a full interval gap, no catch-up burst.
    expect(nextReplicationDelayMs({
      startedAtMs: 0, finishedAtMs: 10 * minute, intervalMinutes: 2,
    })).toBe(2 * minute);
    expect(nextReplicationDelayMs({
      startedAtMs: 0, finishedAtMs: 0, intervalMinutes: 2,
    })).toBe(2 * minute);
  });

  it("scheduler skips non-primary and never overlaps", async () => {
    let runs = 0;
    let primary = false;
    const scheduler = startReplicationScheduler({
      intervalMinutes: 5,
      isPrimary: async () => primary,
      run: async () => { runs++; await new Promise(resolve => setTimeout(resolve, 20)); },
    });
    await scheduler.tickNow();
    expect(runs).toBe(0);
    primary = true;
    await Promise.all([scheduler.tickNow(), scheduler.tickNow()]);
    expect(runs).toBe(1);
    scheduler.stop();
  });
});

describe("failback", () => {
  it("reverse replication + signed failback returns ownership, former primary quarantined", async () => {
    // B is primary (gen 4 after earlier switchover), A reconciled standby.
    const membership = { clusterId, generation: 4, primaryNodeId: b.nodeId, members: [a.nodeId, b.nodeId] };
    const sourceState = statePort(parseClusterState({
      version: 1, nodeId: b.nodeId, revision: 5, role: "primary", membership, operation: null,
    }));
    const targetState = statePort(parseClusterState({
      version: 1, nodeId: a.nodeId, revision: 5, role: "standby", membership, operation: null,
    }));
    const ports: SourcePorts = {
      state: sourceState, audit, local: b, trust: trustOf(a),
      quiesce: async () => undefined, resume: async () => undefined,
      captureCheckpoint: captureOk() as SourcePorts["captureCheckpoint"],
      serveCheckpoint: async () => undefined,
      deliverGrant: async grant => acceptSwitchover({
        ports: {
          state: targetState, audit, local: a, trust: trustOf(b),
          receiveCheckpoint: async () => { throw new Error("unused"); },
          activate: async () => undefined,
          committedCheckpointDigest: async () => grant.payload.checkpointDigest,
        } satisfies TargetPorts,
        grant, signal: new AbortController().signal,
      }),
    };
    const result = await runManualSwitchover({
      ports, targetNodeId: a.nodeId, kind: "failback", planDigest,
      previousCheckpointDigest: null, datasets, homeioDatabaseDatasetId: "homeio-db",
      signal: new AbortController().signal,
    });
    expect(result.generation).toBe(6);
    expect(targetState.current()).toMatchObject({ role: "primary" });
    expect(sourceState.current()).toMatchObject({
      role: "quarantined", operation: { stage: "committed", kind: "failback" },
    });
  });
});
