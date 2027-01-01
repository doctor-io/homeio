import { advanceManualTransfer, prepareManualTransfer } from "../manual-transfer";
import { randomUUID, sign } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PairingStore, pairingProofPayload, type PairingScope } from "../pairing";
import { inspectPeerCertificate, NodeIdentityStore, type NodeIdentity } from "../node-identity";
import { ClusterStateStore } from "../state-store";
import type { ClusterState } from "../state";
import { assessPreflight, type PreflightEvidence } from "../preflight";
import { createAdmissionAcknowledgment, createAdmissionReceipt, verifyAdmissionReceipt } from "../admission-receipt";
import { markerForState } from "../enrollment-marker";
import type { JoinIntent } from "../join-intent";
import { newStandaloneState } from "../state";

let root: string;
let directory: string;
let store: PairingStore;
let stateStore: ClusterStateStore;
let state: ClusterState;
let scope: PairingScope;
let peer: NodeIdentity;
let primaryIdentity: NodeIdentity;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "homeio-ha-trust-"));
  directory = join(root, "pairing");
  store = new PairingStore(directory);
  await store.initialize();
  stateStore = new ClusterStateStore(join(root, "state"));
  const initial = await stateStore.initialize();
  const primary = await new NodeIdentityStore(join(root, "primary")).initialize(initial.nodeId);
  primaryIdentity = primary;
  const primaryCert = inspectPeerCertificate(primary.certificate, initial.nodeId);
  scope = { clusterId: randomUUID(), primaryNodeId: initial.nodeId, generation: 1, primaryCertificatePin: primaryCert.pin };
  state = await stateStore.compareAndSwap(initial.revision, {
    ...initial, revision: 1, role: "primary",
    membership: { clusterId: scope.clusterId, primaryNodeId: initial.nodeId, generation: 1, members: [initial.nodeId] },
  });
  peer = await new NodeIdentityStore(join(root, "peer")).initialize(randomUUID());
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

async function claim() {
  const { invitation, token } = await store.issue(scope);
  const certificate = inspectPeerCertificate(peer.certificate, peer.nodeId);
  await store.claim(scope, {
    invitationId: invitation.id, token, nodeId: peer.nodeId, publicKey: certificate.publicKey,
    signature: sign(null, pairingProofPayload(invitation, peer.nodeId, certificate.publicKey), peer.privateKey).toString("base64url"),
  });
  return { invitation, certificate };
}

function evidence(invitationId: string): PreflightEvidence {
  const capability = { homeioVersion: "2.2.0", databaseSchema: "42", platform: "linux" as const, architecture: "x64" as const, dockerApi: "1.45" };
  const source = {
    version: 1 as const, clusterId: scope.clusterId, primaryNodeId: scope.primaryNodeId,
    manifestDigest: "a".repeat(64), capabilities: capability, workload: { ramBytes: 1024 ** 3, cpuCores: 1 },
    datasets: [{ id: "files", kind: "files" as const, consistency: "quiesced" as const, bytes: 1024, stagingBytes: 1024, entries: 1 }],
    externalDependencies: [],
  };
  const target = {
    version: 1 as const, nodeId: peer.nodeId, capabilities: capability, workload: { ramBytes: 1024 ** 3, cpuCores: 1 },
    hasConflictingWorkloads: false, filesystems: [{
      id: "dev-1", totalBytes: 10 * 1024 ** 3, availableBytes: 8 * 1024 ** 3, availableInodes: 100,
      reserveBytes: 0, localPersistent: true, unixOwnership: true, caseSensitive: true,
    }], mappings: [{ datasetId: "files", filesystemId: "dev-1", path: "files", existing: "empty" as const, replicaClusterId: null, replicaManifestDigest: null }],
  };
  const now = Date.now();
  return { source, target, invitationId, generation: scope.generation, sourceMeasuredAt: now, targetMeasuredAt: now,
    approvedAt: now, approvedPlanDigest: assessPreflight(source, target).planDigest };
}

async function admit() {
  state = await stateStore.compareAndSwap(state.revision, {
    ...state, revision: state.revision + 1,
    membership: { ...state.membership!, generation: state.membership!.generation + 1, members: [...state.membership!.members, peer.nodeId] },
  });
}

describe("durable peer trust and approval", () => {
  it("stages only the exact claimed certificate and activates after exactly one durable membership addition", async () => {
    const { invitation, certificate } = await claim();
    expect(await store.activeTrust(state)).toEqual([]);
    const other = await new NodeIdentityStore(join(root, "other")).initialize(peer.nodeId);
    await expect(store.stageApproval(state, scope.primaryCertificatePin, invitation.id, other.certificate, evidence(invitation.id))).rejects.toMatchObject({ code: "conflict" });
    await expect(store.stageApproval(state, scope.primaryCertificatePin, randomUUID(), peer.certificate, evidence(invitation.id))).rejects.toMatchObject({ code: "conflict" });
    expect((await store.stageApproval(state, scope.primaryCertificatePin, invitation.id, peer.certificate, evidence(invitation.id))).status).toBe("staged");
    const restarted = new PairingStore(directory);
    expect(await restarted.activeTrust(state)).toEqual([]);
    await expect(restarted.issue(scope)).rejects.toMatchObject({ code: "conflict" });
    await expect(restarted.activateApproved(state, invitation.id, evidence(invitation.id))).rejects.toMatchObject({ code: "conflict" });
    await admit();
    const wrong = { ...state, membership: { ...state.membership!, members: [...state.membership!.members, randomUUID()] } };
    await expect(restarted.activateApproved(wrong, invitation.id, evidence(invitation.id))).rejects.toMatchObject({ code: "conflict" });
    expect(await restarted.activeTrust(state)).toEqual([]);
    await restarted.activateApproved(state, invitation.id, evidence(invitation.id));
    expect(await new PairingStore(directory).activeTrust(state)).toEqual([certificate]);
    const prepared = prepareManualTransfer(state, peer.nodeId, "switchover");
    const operationId = prepared.operation!.id;
    const isolated = advanceManualTransfer(prepared, { type: "isolation-recorded", operationId });
    const checkpointed = advanceManualTransfer(isolated, { type: "checkpoint-recorded", operationId, digest: "a".repeat(64) });
    await expect(restarted.activeTrust(checkpointed)).rejects.toMatchObject({ code: "conflict" });
    await expect(restarted.activeTrust(isolated, "handoff")).rejects.toMatchObject({ code: "conflict" });
    expect(await restarted.activeTrust(checkpointed, "handoff")).toEqual([certificate]);
    expect(await restarted.activeTrust({ ...state, membership: { ...state.membership!, generation: 1 } })).toEqual([]);
    expect(await restarted.activeTrust({ ...state, membership: { ...state.membership!, members: [state.nodeId] } })).toEqual([]);
  });

  it("requires fresh approved preflight for the exact peer and blocks storage or plan changes", async () => {
    const { invitation } = await claim();
    const approval = evidence(invitation.id);
    const insufficient = structuredClone(approval);
    insufficient.target.filesystems[0].availableBytes = 1;
    await expect(store.stageApproval(state, scope.primaryCertificatePin, invitation.id, peer.certificate, insufficient)).rejects.toMatchObject({ code: "conflict" });
    const changed = structuredClone(approval);
    changed.target.mappings[0].path = "different";
    await expect(store.stageApproval(state, scope.primaryCertificatePin, invitation.id, peer.certificate, changed)).rejects.toMatchObject({ code: "conflict" });
    await expect(store.stageApproval(state, scope.primaryCertificatePin, invitation.id, peer.certificate, { ...approval, approvedAt: Date.now() - 301_000 })).rejects.toMatchObject({ code: "conflict" });
    await expect(store.stageApproval(state, scope.primaryCertificatePin, invitation.id, peer.certificate, { ...approval, invitationId: randomUUID() })).rejects.toMatchObject({ code: "conflict" });
    approval.target.filesystems[0].availableBytes -= 1024;
    const grant = await store.stageApproval(state, scope.primaryCertificatePin, invitation.id, peer.certificate, approval);
    expect(grant.preflightPlanDigest).toBe(approval.approvedPlanDigest);
    expect(grant.preflightMeasurementDigest).toMatch(/^[a-f0-9]{64}$/);
  });

  it("revokes a peer before membership removal, persists revocation, and prevents reusing the retired key", async () => {
    const { invitation, certificate } = await claim();
    await store.stageApproval(state, scope.primaryCertificatePin, invitation.id, peer.certificate, evidence(invitation.id));
    await admit();
    await store.activateApproved(state, invitation.id, evidence(invitation.id));
    await expect(store.revoke(state, invitation.id, "0".repeat(64))).rejects.toMatchObject({ code: "conflict" });
    await store.revoke(state, invitation.id, certificate.pin);
    const restarted = new PairingStore(directory);
    expect(await restarted.activeTrust(state)).toEqual([]);
    await expect(restarted.activateApproved(state, invitation.id, evidence(invitation.id))).rejects.toMatchObject({ code: "conflict" });
    // Simulate a later explicit membership removal; actual removal workflow is
    // a subsequent phase, not implemented by the trust ledger.
    state = { ...state, membership: { ...state.membership!, generation: 3, members: [state.nodeId] } };
    scope = { ...scope, generation: 3 };
    const second = await claim();
    await expect(restarted.stageApproval(state, scope.primaryCertificatePin, second.invitation.id, peer.certificate, evidence(second.invitation.id))).rejects.toMatchObject({ code: "conflict" });
    await restarted.cancel(scope, second.invitation.id);
    peer = await new NodeIdentityStore(join(root, "replacement")).initialize(peer.nodeId);
    const replacement = await claim();
    await expect(restarted.stageApproval(state, scope.primaryCertificatePin, replacement.invitation.id, peer.certificate, evidence(replacement.invitation.id))).resolves.toMatchObject({ status: "staged" });
  });

  it("atomically excludes concurrent approval and cancellation, and refuses stale scope", async () => {
    const { invitation } = await claim();
    const wrong = { ...state, membership: { ...state.membership!, generation: 2 } };
    await expect(store.stageApproval(wrong, scope.primaryCertificatePin, invitation.id, peer.certificate, evidence(invitation.id))).rejects.toMatchObject({ code: "conflict" });
    const results = await Promise.allSettled([
      store.cancel(scope, invitation.id),
      new PairingStore(directory).stageApproval(state, scope.primaryCertificatePin, invitation.id, peer.certificate, evidence(invitation.id)),
    ]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(await store.activeTrust(state)).toEqual([]);
  });

  it("rejects unrelated cluster state, prohibits changing ledger binding, and allows sequential extra nodes", async () => {
    const first = await claim();
    await store.stageApproval(state, scope.primaryCertificatePin, first.invitation.id, peer.certificate, evidence(first.invitation.id));
    await admit();
    await store.activateApproved(state, first.invitation.id, evidence(first.invitation.id));
    const receipt = await createAdmissionReceipt(state, primaryIdentity, store, first.invitation.id);
    const intent: JoinIntent = {
      status: "admission-received", invitationId: first.invitation.id, clusterId: scope.clusterId, primaryNodeId: scope.primaryNodeId,
      sourceGeneration: scope.generation, primaryPin: scope.primaryCertificatePin, primaryCertificate: primaryIdentity.certificate,
      nodeId: peer.nodeId, nodePin: first.certificate.pin, codeDigest: "0".repeat(64), endpoint: { host: "127.0.0.1", port: 9443 },
      approvedPlanDigest: receipt.payload.preflightPlanDigest, receipt,
    };
    const standby = verifyAdmissionReceipt(receipt, intent, peer, { ...newStandaloneState(), nodeId: peer.nodeId }).standby;
    const ack = createAdmissionAcknowledgment(intent, peer, standby, markerForState(standby));
    await store.acknowledgeAdmission(state, primaryIdentity, receipt, ack, first.invitation.id);
    await expect(store.activeTrust({ ...state, membership: { ...state.membership!, clusterId: randomUUID() } })).rejects.toMatchObject({ code: "conflict" });
    await expect(store.issue({ ...scope, primaryNodeId: randomUUID() })).rejects.toMatchObject({ code: "conflict" });
    scope = { ...scope, generation: 2 };
    peer = await new NodeIdentityStore(join(root, "third")).initialize(randomUUID());
    const second = await claim();
    await store.stageApproval(state, scope.primaryCertificatePin, second.invitation.id, peer.certificate, evidence(second.invitation.id));
    await admit();
    await store.activateApproved(state, second.invitation.id, evidence(second.invitation.id));
    expect(await store.activeTrust(state)).toHaveLength(2);
  });
});
