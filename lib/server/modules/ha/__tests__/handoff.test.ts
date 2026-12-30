import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  abortPreparedTransfer, acceptHandoff, completeHandoffPromotion,
  createHandoffAcknowledgment, createHandoffGrant, reconcileFormerSource,
  verifyHandoffAcknowledgment,
} from "../handoff";
import { advanceManualTransfer, prepareManualTransfer } from "../manual-transfer";
import { inspectPeerCertificate, NodeIdentityStore, type NodeIdentity } from "../node-identity";
import { parseClusterState, type ClusterState } from "../state";
import { startupDisposition } from "../startup-policy";

const digest = "a".repeat(64);
let root: string;
let a: NodeIdentity;
let b: NodeIdentity;
let clusterId: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "homeio-ha-handoff-"));
  a = await new NodeIdentityStore(join(root, "a")).initialize(randomUUID());
  b = await new NodeIdentityStore(join(root, "b")).initialize(randomUUID());
  clusterId = randomUUID();
});
afterAll(async () => { await rm(root, { recursive: true, force: true }); });

function states(): { source: ClusterState; target: ClusterState } {
  const membership = { clusterId, generation: 2, primaryNodeId: a.nodeId, members: [a.nodeId, b.nodeId] };
  return {
    source: parseClusterState({ version: 1, nodeId: a.nodeId, revision: 3, role: "primary", membership, operation: null }),
    target: parseClusterState({ version: 1, nodeId: b.nodeId, revision: 3, role: "standby", membership, operation: null }),
  };
}
function trustOf(identity: NodeIdentity) {
  return [inspectPeerCertificate(identity.certificate, identity.nodeId)];
}
function checkpointedSource() {
  const { source, target } = states();
  const prepared = prepareManualTransfer(source, b.nodeId, "switchover");
  const operationId = prepared.operation!.id;
  const isolated = advanceManualTransfer(prepared, { type: "isolation-recorded", operationId });
  const checkpointed = advanceManualTransfer(isolated, { type: "checkpoint-recorded", operationId, digest });
  return { source, target, prepared, isolated, checkpointed, operationId };
}

describe("signed manual handoff", () => {
  it("promotes the target in two durable steps and reconciles the source", () => {
    const { target, checkpointed, operationId } = checkpointedSource();
    const grant = createHandoffGrant({ state: checkpointed, local: a, trust: trustOf(b) });
    const accepted = acceptHandoff({
      grant, state: target, local: b, trust: trustOf(a), committedCheckpointDigest: digest,
    });
    expect(accepted).toMatchObject({ role: "quarantined", membership: { generation: 3, primaryNodeId: null } });
    const promoted = completeHandoffPromotion({
      grant, state: accepted, local: b, trust: trustOf(a), committedCheckpointDigest: digest,
    });
    expect(promoted).toMatchObject({ role: "primary", membership: { generation: 4, primaryNodeId: b.nodeId } });
    // Replay is impossible: the promoted node is no longer standby/quarantined.
    expect(() => acceptHandoff({
      grant, state: promoted, local: b, trust: trustOf(a), committedCheckpointDigest: digest,
    })).toThrow();
    const ack = createHandoffAcknowledgment({ grant, state: promoted, local: b });
    verifyHandoffAcknowledgment({ acknowledgment: ack, grant, state: checkpointed, trust: trustOf(b) });
    const committed = advanceManualTransfer(checkpointed, { type: "handoff-recorded", operationId });
    const reconciled = reconcileFormerSource({
      state: committed, reverseCheckpointDigest: "b".repeat(64), reverseCheckpointSourceNodeId: b.nodeId,
    });
    expect(reconciled).toMatchObject({ role: "standby", operation: null, membership: { generation: 4, primaryNodeId: b.nodeId } });
    for (const state of [accepted, reconciled]) {
      const marker = { version: 1, nodeId: state.nodeId, clusterId, revision: state.revision, generation: state.membership!.generation };
      expect(startupDisposition(true, state, marker).sharedWrites).toBe(false);
    }
  });

  it("rejects grants before isolation/checkpoint and wrong checkpoint evidence", () => {
    const { target, prepared, isolated, checkpointed } = checkpointedSource();
    expect(() => createHandoffGrant({ state: prepared, local: a, trust: trustOf(b) })).toThrow("conflict");
    expect(() => createHandoffGrant({ state: isolated, local: a, trust: trustOf(b) })).toThrow("conflict");
    const grant = createHandoffGrant({ state: checkpointed, local: a, trust: trustOf(b) });
    expect(() => acceptHandoff({
      grant, state: target, local: b, trust: trustOf(a), committedCheckpointDigest: "c".repeat(64),
    })).toThrow("conflict");
    // Revoked/unknown source trust fails closed.
    expect(() => acceptHandoff({
      grant, state: target, local: b, trust: [], committedCheckpointDigest: digest,
    })).toThrow("conflict");
  });

  it("rejects tampered and expired grants", () => {
    const { target, checkpointed } = checkpointedSource();
    const grant = createHandoffGrant({ state: checkpointed, local: a, trust: trustOf(b) });
    const tampered = { ...grant, payload: { ...grant.payload, checkpointDigest: "d".repeat(64) } };
    expect(() => acceptHandoff({
      grant: tampered, state: target, local: b, trust: trustOf(a), committedCheckpointDigest: "d".repeat(64),
    })).toThrow("conflict");
    const now = Date.now();
    const expired = { ...grant, payload: { ...grant.payload, issuedAt: now - 20 * 60_000, expiresAt: now - 10 * 60_000 } };
    expect(() => acceptHandoff({
      grant: expired, state: target, local: b, trust: trustOf(a), committedCheckpointDigest: digest,
    })).toThrow("conflict");
  });

  it("allows abort only before isolation and reconciliation only after commit", () => {
    const { prepared, isolated, checkpointed } = checkpointedSource();
    expect(abortPreparedTransfer(prepared)).toMatchObject({ role: "primary", operation: null });
    expect(() => abortPreparedTransfer(isolated)).toThrow("conflict");
    expect(() => reconcileFormerSource({
      state: checkpointed, reverseCheckpointDigest: "b".repeat(64), reverseCheckpointSourceNodeId: b.nodeId,
    })).toThrow("conflict");
  });
});
