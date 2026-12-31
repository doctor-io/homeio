import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseHaConfig } from "../config";
import { inspectPeerCertificate, NodeIdentityStore } from "../node-identity";
import { buildSignedAdmissionEvidence, signPreflightMeasurement } from "../preflight-signature";

describe("HA authenticated preflight exchange", () => {
  it("binds fresh measurements to pinned peers, invitation, config and local approval", async () => {
    const root = await mkdtemp(join(tmpdir(), "ha-preflight-signed-"));
    try {
      const scope = { invitationId: randomUUID(), clusterId: randomUUID(), primaryNodeId: randomUUID(), targetNodeId: randomUUID(), generation: 1 };
      const primary = await new NodeIdentityStore(join(root, "primary")).initialize(scope.primaryNodeId);
      const standby = await new NodeIdentityStore(join(root, "standby")).initialize(scope.targetNodeId);
      const configFor = (peerNodeId: string) => parseHaConfig({
        version: 1, peerEndpoint: { host: "127.0.0.1", port: 47821 }, peerNodeId,
        datasets: [{ datasetId: "db", kind: "database-checkpoint", consistency: "logical-dump", maxSpoolBytes: 4096 }],
        sourceRoots: {}, stagingRoots: { db: "/srv/staging" },
        planDigest: "a".repeat(64), layoutDigest: "b".repeat(64), maxBundleBytes: 4096,
        replicationIntervalMinutes: null, automaticFailover: false,
      });
      const primaryConfig = configFor(standby.nodeId), targetConfig = configFor(primary.nodeId);
      const capabilities = { homeioVersion: "2.2.0", databaseSchema: "42", platform: "linux" as const, architecture: "x64" as const, dockerApi: "1.45" };
      const sourceMeasurement = { version: 1 as const, clusterId: scope.clusterId, primaryNodeId: primary.nodeId,
        manifestDigest: "a".repeat(64), capabilities, workload: { ramBytes: 1024, cpuCores: 1 },
        datasets: [{ id: "db", kind: "database-checkpoint" as const, consistency: "logical-dump" as const, bytes: 1024, stagingBytes: 1024, entries: 24 }],
        externalDependencies: [] };
      const targetMeasurement = { version: 1 as const, nodeId: standby.nodeId, capabilities, workload: { ramBytes: 1024, cpuCores: 1 },
        hasConflictingWorkloads: false, filesystems: [{ id: "dev-1", totalBytes: 10 * 1024 ** 3, availableBytes: 8 * 1024 ** 3,
          availableInodes: 100, reserveBytes: 0, localPersistent: true, unixOwnership: true, caseSensitive: true }],
        mappings: [{ datasetId: "db", filesystemId: "dev-1", path: "staging", existing: "empty" as const, replicaClusterId: null, replicaManifestDigest: null }] };
      const now = Date.now();
      const sourceInput = { identity: primary, scope, config: primaryConfig, kind: "source" as const, measurement: sourceMeasurement, measuredAt: now };
      const targetInput = { identity: standby, scope, config: targetConfig, kind: "target" as const, measurement: targetMeasurement, measuredAt: now };
      const options = { scope, source: signPreflightMeasurement(sourceInput), target: signPreflightMeasurement(targetInput),
        primary: inspectPeerCertificate(primary.certificate, primary.nodeId), standby: inspectPeerCertificate(standby.certificate, standby.nodeId),
        localNodeId: primary.nodeId, localConfig: primaryConfig };
      const approved = buildSignedAdmissionEvidence(options);
      expect(approved.report.allowed).toBe(true);
      expect(buildSignedAdmissionEvidence({ ...options, localNodeId: standby.nodeId, localConfig: targetConfig }).config.planDigest)
        .toBe(approved.config.planDigest);
      for (const candidate of [
        { ...options, scope: { ...scope, invitationId: randomUUID() } },
        { ...options, source: { ...options.source, signature: "A".repeat(86) } },
        { ...options, standby: options.primary },
        { ...options, localConfig: { ...primaryConfig, stagingRoots: { db: "/srv/other" } } },
        { ...options, target: signPreflightMeasurement({ ...targetInput, measuredAt: now - 6 * 60_000 }) },
        { ...options, target: signPreflightMeasurement({ ...targetInput, measurement: { ...targetMeasurement, hasConflictingWorkloads: true } }) },
      ]) expect(() => buildSignedAdmissionEvidence(candidate)).toThrow();
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
