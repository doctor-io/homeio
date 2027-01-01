import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createAdmissionAcknowledgment, createAdmissionReceipt, verifyAdmissionReceipt } from "../admission-receipt";
import { startBootstrapListener } from "../bootstrap-transport";
import { EnrollmentMarkerStore } from "../enrollment-marker";
import { encodeJoinCode } from "../join-code";
import { JoinIntentStore } from "../join-intent";
import { inspectPeerCertificate, NodeIdentityStore } from "../node-identity";
import { PairingStore } from "../pairing";
import { assessPreflight, type PreflightEvidence } from "../preflight";
import { completeStandbyAdmission } from "../standby-admission";
import { completePrimaryAdmission } from "../primary-admission";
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
  it.each(["before-state", "before-marker", "before-trust"] as const)("resumes %s interruption, verifies signed roster and requires signed ack", async (interruption) => {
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
        datasets: [{ id: "files", kind: "files" as const, consistency: "quiesced" as const, bytes: 1024, stagingBytes: 1024, entries: 1 }], externalDependencies: [] };
      const backup = { version: 1 as const, nodeId: target.nodeId, capabilities: capability, workload: { ramBytes: 1024, cpuCores: 1 },
        hasConflictingWorkloads: false, filesystems: [{ id: "dev-1", totalBytes: 10 * 1024 ** 3, availableBytes: 8 * 1024 ** 3,
          availableInodes: 100, reserveBytes: 0, localPersistent: true, unixOwnership: true, caseSensitive: true }],
        mappings: [{ datasetId: "files", filesystemId: "dev-1", path: "files", existing: "empty" as const, replicaClusterId: null, replicaManifestDigest: null }] };
      const now = Date.now();
      const evidence: PreflightEvidence = { source, target: backup, invitationId: invitation.invitation.id, generation: 1,
        sourceMeasuredAt: now, targetMeasuredAt: now, approvedAt: now, approvedPlanDigest: assessPreflight(source, backup).planDigest };
      await intentStore.approvePreflight(invitation.invitation.id, evidence);
      const sourceMarker = new EnrollmentMarkerStore(join(root, "source-marker"), join(root, "source-state"));
      await sourceMarker.initialize(primary);
      const primaryPorts = { stateStore: sourceState, markerStore: sourceMarker, pairing: sourceTrust, identity: local };
      const approval = { invitationId: invitation.invitation.id, certificate: target.certificate, evidence };
      const failure = new Error("Simulated interruption");
      const injected = interruption === "before-state" ? vi.spyOn(sourceState, "compareAndSwap").mockRejectedValueOnce(failure)
        : interruption === "before-marker" ? vi.spyOn(sourceMarker, "advance").mockRejectedValueOnce(failure)
          : vi.spyOn(sourceTrust, "activateApproved").mockRejectedValueOnce(failure);
      try {
        await expect(completePrimaryAdmission(primaryPorts, approval)).rejects.toThrow(failure.message);
      } finally { injected.mockRestore(); }
      const interruptedState = await sourceState.load();
      expect(interruptedState.revision).toBe(interruption === "before-state" ? 1 : 2);
      await expect(createAdmissionReceipt(interruptedState, local, sourceTrust, invitation.invitation.id)).rejects.toMatchObject({ code: "conflict" });
      await expect(completePrimaryAdmission(primaryPorts, { ...approval, certificate: local.certificate })).rejects.toMatchObject({ code: "conflict" });
      await expect(completePrimaryAdmission(primaryPorts, { ...approval, evidence: { ...evidence, approvedPlanDigest: "0".repeat(64) } })).rejects.toMatchObject({ code: "conflict" });
      expect(await sourceState.load()).toEqual(interruptedState);
      const validMarker = await sourceMarker.load();
      const mismatched = vi.spyOn(sourceMarker, "load").mockResolvedValueOnce({ ...validMarker, clusterId: randomUUID() });
      try {
        await expect(completePrimaryAdmission(primaryPorts, approval)).rejects.toMatchObject({ code: "conflict" });
      } finally { mismatched.mockRestore(); }
      expect(await sourceMarker.load()).toEqual(validMarker);
      // Reopen durable stores, as after a process restart.
      const reopened = { ...primaryPorts, stateStore: new ClusterStateStore(join(root, "source-state")),
        markerStore: new EnrollmentMarkerStore(join(root, "source-marker"), join(root, "source-state")),
        pairing: new PairingStore(join(root, "source-trust")) };
      const result = await completePrimaryAdmission(reopened, approval);
      primary = result.state;
      const receipt = result.receipt;
      expect(primary.revision).toBe(2);
      expect(primary.membership?.members).toEqual([local.nodeId, target.nodeId]);
      expect((await sourceMarker.load()).revision).toBe(2);
      const replay = await completePrimaryAdmission(reopened, approval);
      expect(replay.state).toEqual(primary);
      expect(replay.receipt.payload.sourceMembership).toBe(receipt.payload.sourceMembership);
      await expect(sourceTrust.issue({ ...scope, generation: 2 })).rejects.toMatchObject({ code: "conflict" });
      const intent = (await intentStore.load())!;
      expect(() => verifyAdmissionReceipt({ ...receipt, payload: { ...receipt.payload, preflightMeasurementDigest: "0".repeat(64) } }, intent, target, standalone)).toThrow("HA state: conflict");
      expect(() => verifyAdmissionReceipt(receipt, { ...intent, approvedPlanDigest: null }, target, standalone)).toThrow("HA state: conflict");
      // Expiration still prevents accepting a never-recorded receipt.
      const expired = vi.spyOn(Date, "now").mockReturnValue(receipt.payload.expiresAt + 1);
      try {
        await expect(intentStore.saveAdmission(receipt, target, standalone)).rejects.toMatchObject({ code: "conflict" });
      } finally { expired.mockRestore(); }
      await intentStore.saveAdmission(receipt, target, standalone);
      // An already accepted exact receipt must survive a longer interruption.
      const recoveryClock = vi.spyOn(Date, "now").mockReturnValue(receipt.payload.expiresAt + 1);
      try {
        const saved = (await new JoinIntentStore(join(root, "target-intent")).load())!;
        const verified = verifyAdmissionReceipt(saved.receipt, saved, target, standalone);
        const targetTrust = new PairingStore(join(root, "target-trust"));
        await targetTrust.initialize();
        await expect(targetTrust.installReceivedTrust(receipt, saved, target, standalone)).rejects.toMatchObject({ code: "conflict" });
        // Disposable state only, not actual production isolation. Independent
        // marker is written before standby state so an interrupted write blocks.
        const marker = new EnrollmentMarkerStore(join(root, "target-marker"), join(root, "target-state"));
        await marker.initialize(verified.standby);
        const ports = { stateStore: targetState, markerStore: marker, pairing: targetTrust,
          joinIntent: intentStore, identity: target };
        const completed = await completeStandbyAdmission(ports, receipt, null);
        const standby = completed.state;
        expect(await targetState.load()).toEqual(standby);
        const retried = await completeStandbyAdmission(ports, receipt, null);
        expect(retried).toEqual(completed);
        await expect(completeStandbyAdmission(ports, { ...receipt, signature: "A".repeat(86) }, null))
          .rejects.toMatchObject({ code: "conflict" });
        expect(await new PairingStore(join(root, "target-trust")).activeTrust(standby)).toEqual([primaryCert]);
        const persistedMarker = await marker.load();
        expect(() => createAdmissionAcknowledgment(saved, target, standby, { ...persistedMarker, revision: 0 })).toThrow("HA state: conflict");
        const ack = createAdmissionAcknowledgment(saved, target, standby, persistedMarker);
        await expect(sourceTrust.acknowledgeAdmission(primary, local, receipt, { ...ack, receiptDigest: "0".repeat(64) }, invitation.invitation.id)).rejects.toMatchObject({ code: "conflict" });
        await sourceTrust.acknowledgeAdmission(primary, local, receipt, ack, invitation.invitation.id);
        await expect(sourceTrust.issue({ ...scope, generation: 2 })).resolves.toBeDefined();
      } finally { recoveryClock.mockRestore(); }
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
