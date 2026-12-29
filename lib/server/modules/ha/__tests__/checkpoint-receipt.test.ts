import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createCheckpointReceipt, verifyCheckpointReceipt } from "../checkpoint-receipt";
import { inspectPeerCertificate, NodeIdentityStore, type NodeIdentity, type PeerCertificate } from "../node-identity";
import { markerForState, type EnrollmentMarker } from "../enrollment-marker";
import type { OperationalStatusContext } from "../operational-status";
import { parseClusterState, type ClusterState } from "../state";
import type { CheckpointSet } from "../checkpoint-set";

let root: string;
let a: NodeIdentity, b: NodeIdentity;
let primary: ClusterState, standby: ClusterState;
let primaryMarker: EnrollmentMarker, standbyMarker: EnrollmentMarker;
let primaryTrust: PeerCertificate[], standbyTrust: PeerCertificate[];
let source: OperationalStatusContext, target: OperationalStatusContext;
let set: CheckpointSet;
const expected = { planDigest: "b".repeat(64), previousCheckpointDigest: null };

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "homeio-ha-receipt-"));
  a = await new NodeIdentityStore(join(root, "a")).initialize(randomUUID());
  b = await new NodeIdentityStore(join(root, "b")).initialize(randomUUID());
});
afterAll(async () => { vi.restoreAllMocks(); await rm(root, { recursive: true, force: true }); });

beforeEach(() => {
  vi.restoreAllMocks();
  const membership = { clusterId: randomUUID(), generation: 2, primaryNodeId: a.nodeId, members: [a.nodeId, b.nodeId] };
  primary = parseClusterState({ version: 1, nodeId: a.nodeId, revision: 1, role: "primary", membership, operation: null });
  standby = parseClusterState({ version: 1, nodeId: b.nodeId, revision: 1, role: "standby", membership, operation: null });
  primaryMarker = markerForState(primary);
  standbyMarker = markerForState(standby);
  primaryTrust = [inspectPeerCertificate(b.certificate, b.nodeId)];
  standbyTrust = [inspectPeerCertificate(a.certificate, a.nodeId)];
  source = { local: a, pairing: { activeTrust: async () => primaryTrust }, loadState: async () => primary, loadMarker: async () => primaryMarker };
  target = { local: b, pairing: { activeTrust: async () => standbyTrust }, loadState: async () => standby, loadMarker: async () => standbyMarker };
  set = { scope: { version: 1, clusterId: membership.clusterId, generation: 2, sourceNodeId: a.nodeId, targetNodeId: b.nodeId,
    checkpointId: randomUUID(), ...expected }, digest: "a".repeat(64), datasets: 2, entries: 4, files: 2, bytes: 100, largestFile: 60 };
});

describe("HA signed ordinary checkpoint receipt", () => {
  it("uses actual Ed25519 source identity and exact current scope", async () => {
    const receipt = await createCheckpointReceipt(source, set, expected.planDigest);
    const verified = await verifyCheckpointReceipt(target, receipt, expected);
    expect(verified).toEqual({ set, sourceReceiptDigest: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(await verifyCheckpointReceipt(target, receipt, expected)).toEqual(verified);
    await expect(verifyCheckpointReceipt(target, { ...receipt, payload: { ...receipt.payload, set: { ...set, bytes: 99 } } }, expected)).rejects.toMatchObject({ code: "conflict" });
    await expect(verifyCheckpointReceipt(target, receipt, { ...expected, planDigest: "c".repeat(64) })).rejects.toMatchObject({ code: "conflict" });
    await expect(verifyCheckpointReceipt(target, receipt, { ...expected, previousCheckpointDigest: "c".repeat(64) })).rejects.toMatchObject({ code: "conflict" });
  });

  it("rejects revoked trust, stale marker, wrong signing role and changed cluster generation", async () => {
    const receipt = await createCheckpointReceipt(source, set, expected.planDigest);
    standbyTrust = [];
    await expect(verifyCheckpointReceipt(target, receipt, expected)).rejects.toMatchObject({ code: "conflict" });
    standbyTrust = [inspectPeerCertificate(a.certificate, a.nodeId)];
    standbyMarker = { ...standbyMarker, revision: 0 };
    await expect(verifyCheckpointReceipt(target, receipt, expected)).rejects.toMatchObject({ code: "conflict" });
    standbyMarker = markerForState(standby);
    await expect(createCheckpointReceipt(target, set, expected.planDigest)).rejects.toMatchObject({ code: "conflict" });
    standby = parseClusterState({ ...standby, revision: 2, membership: { ...standby.membership, generation: 3 } });
    standbyMarker = markerForState(standby);
    await expect(verifyCheckpointReceipt(target, receipt, expected)).rejects.toMatchObject({ code: "conflict" });
    primaryTrust = [];
    await expect(createCheckpointReceipt(source, set, expected.planDigest)).rejects.toMatchObject({ code: "conflict" });
  });

  it("allows expiry bypass only for the exact already-admitted receipt with fresh trust", async () => {
    const receipt = await createCheckpointReceipt(source, set, expected.planDigest);
    const admitted = await verifyCheckpointReceipt(target, receipt, expected);
    vi.spyOn(Date, "now").mockReturnValue(receipt.payload.expiresAt + 1);
    await expect(verifyCheckpointReceipt(target, receipt, expected)).rejects.toMatchObject({ code: "conflict" });
    await expect(verifyCheckpointReceipt(target, receipt, { ...expected, resumeReceiptDigest: "0".repeat(64) })).rejects.toMatchObject({ code: "conflict" });
    await expect(verifyCheckpointReceipt(target, receipt, { ...expected, resumeReceiptDigest: admitted.sourceReceiptDigest })).resolves.toEqual(admitted);
    standbyTrust = [];
    await expect(verifyCheckpointReceipt(target, receipt, { ...expected, resumeReceiptDigest: admitted.sourceReceiptDigest })).rejects.toMatchObject({ code: "conflict" });
  });
});
