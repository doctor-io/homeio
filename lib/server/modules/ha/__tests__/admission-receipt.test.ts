import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createAdmissionAcknowledgment, createAdmissionReceipt, verifyAdmissionReceipt } from "../admission-receipt";
import { startBootstrapListener } from "../bootstrap-transport";
import { EnrollmentMarkerStore } from "../enrollment-marker";
import { encodeJoinCode } from "../join-code";
import { JoinIntentStore } from "../join-intent";
import { inspectPeerCertificate, NodeIdentityStore } from "../node-identity";
import { PairingStore } from "../pairing";
import { assessPreflight, type PreflightEvidence } from "../preflight";
import { ClusterStateStore } from "../state-store";

async function availablePort() {
  const server = createServer();
  try {
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
    const a = server.address();
    if (!a || typeof a === "string") throw new Error("No test listener");
    return a.port;
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
}

describe("signed admission handoff", () => {
  it("verifies receipt and roster, persists standby intent/state/trust, and requires signed ack before another join", async () => {
    const root = await mkdtemp(join(tmpdir(), "homeio-ha-admit-"));
    try {
      const sourceState = new ClusterStateStore(join(root, "source-state"));
      const targetState = new ClusterStateStore(join(root, "target-state"));
      const original = await sourceState.initialize(), standalone = await targetState.initialize();
      const local = await new NodeIdentityStore(join(root, "primary")).initialize(original.nodeId);
      const target = await new NodeIdentityStore(join(root, "standby")).initialize(standalone.nodeId);
      const primaryCert = inspectPeerCertificate(local.certificate, local.nodeId);
      const scope = { clusterId: randomUUID(), primaryNodeId: local.nodeId, generation: 1, primaryCertificatePin: primaryCert.pin };
      let primary = await sourceState.compareAndSwap(0, {
        ...original, revision: 1, role: "primary",
        membership: { clusterId: scope.clusterId, primaryNodeId: local.nodeId, generation: 1, members: [local.nodeId] },
      });
      const sourceTrust = new PairingStore(join(root, "source-trust"));
      await sourceTrust.initialize();
      const intentStore = new JoinIntentStore(join(root, "target-intent"));
      await intentStore.initialize();
      const invitation = await sourceTrust.issue(scope);
      const endpoint = { host: "127.0.0.1", port: await availablePort() };
      const listener = await startBootstrapListener({ endpoint, local, invitation: invitation.invitation, pairing: sourceTrust, loadState: () => sourceState.load() });
      try {
        const code = encodeJoinCode({ ...invitation, endpoint, certificate: local.certificate });
        await intentStore.prepare(code, target, standalone);
        await intentStore.claim(code, target, standalone);
      } finally { await listener.close(); }
      const capability = { homeioVersion: "2.2.0", databaseSchema: "42", platform: "linux" as const, architecture: "x64" as const, dockerApi: "1.45" };
      const source = { version: 1 as const, clusterId: scope.clusterId, primaryNodeId: local.nodeId,
        manifestDigest: "a".repeat(64), capabilities: capability, workload: { ramBytes: 1024, cpuCores: 1 },
        datasets: [{ id: "files", kind: "files" as const, consistency: "quiesced" as const, bytes: 1024, stagingBytes: 1024, entries: 1 }] };
      const backup = { version: 1 as const, nodeId: target.nodeId, capabilities: capability, workload: { ramBytes: 1024, cpuCores: 1 },
        hasConflictingWorkloads: false, filesystems: [{ id: "dev-1", totalBytes: 10 * 1024 ** 3, availableBytes: 8 * 1024 ** 3,
          availableInodes: 100, reserveBytes: 0, localPersistent: true, unixOwnership: true, caseSensitive: true }],
        mappings: [{ datasetId: "files", filesystemId: "dev-1", path: "files", existing: "empty" as const, replicaClusterId: null, replicaManifestDigest: null }] };
      const now = Date.now();
      const evidence: PreflightEvidence = { source, target: backup, invitationId: invitation.invitation.id, generation: 1,
        sourceMeasuredAt: now, targetMeasuredAt: now, approvedAt: now, approvedPlanDigest: assessPreflight(source, backup).planDigest };
      await intentStore.approvePreflight(invitation.invitation.id, evidence);
      await sourceTrust.stageApproval(primary, primaryCert.pin, invitation.invitation.id, target.certificate, evidence);
      await expect(createAdmissionReceipt(primary, local, sourceTrust, invitation.invitation.id)).rejects.toMatchObject({ code: "conflict" });
      primary = await sourceState.compareAndSwap(1, { ...primary, revision: 2,
        membership: { ...primary.membership!, generation: 2, members: [local.nodeId, target.nodeId] } });
      await sourceTrust.activateApproved(primary, invitation.invitation.id, evidence);
      const receipt = await createAdmissionReceipt(primary, local, sourceTrust, invitation.invitation.id);
      await expect(sourceTrust.issue({ ...scope, generation: 2 })).rejects.toMatchObject({ code: "conflict" });
      const intent = (await intentStore.load())!;
      expect(() => verifyAdmissionReceipt({ ...receipt, payload: { ...receipt.payload, preflightMeasurementDigest: "0".repeat(64) } }, intent, target, standalone)).toThrow("HA state: conflict");
      expect(() => verifyAdmissionReceipt(receipt, { ...intent, approvedPlanDigest: null }, target, standalone)).toThrow("HA state: conflict");
      await intentStore.saveAdmission(receipt, target, standalone);
      const saved = (await new JoinIntentStore(join(root, "target-intent")).load())!;
      const verified = verifyAdmissionReceipt(saved.receipt, saved, target, standalone);
      const targetTrust = new PairingStore(join(root, "target-trust"));
      await targetTrust.initialize();
      await expect(targetTrust.installReceivedTrust(receipt, saved, target, standalone)).rejects.toMatchObject({ code: "conflict" });
      // Disposable state only, not actual production isolation. Independent
      // marker is written before standby state so an interrupted write blocks.
      const marker = new EnrollmentMarkerStore(join(root, "target-marker"), join(root, "target-state"));
      await marker.initialize(verified.standby);
      const standby = await targetState.compareAndSwap(0, verified.standby);
      await targetTrust.installReceivedTrust(receipt, saved, target, standby);
      expect(await new PairingStore(join(root, "target-trust")).activeTrust(standby)).toEqual([primaryCert]);
      const persistedMarker = await marker.load();
      expect(() => createAdmissionAcknowledgment(saved, target, standby, { ...persistedMarker, revision: 0 })).toThrow("HA state: conflict");
      const ack = createAdmissionAcknowledgment(saved, target, standby, persistedMarker);
      await expect(sourceTrust.acknowledgeAdmission(primary, local, receipt, { ...ack, receiptDigest: "0".repeat(64) }, invitation.invitation.id)).rejects.toMatchObject({ code: "conflict" });
      await sourceTrust.acknowledgeAdmission(primary, local, receipt, ack, invitation.invitation.id);
      await expect(sourceTrust.issue({ ...scope, generation: 2 })).resolves.toBeDefined();
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
