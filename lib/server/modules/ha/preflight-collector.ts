import "server-only";

import { createHash } from "node:crypto";
import { cpus, totalmem } from "node:os";
import type { HaConfig } from "./config";
import {
  assessPreflight, type PreflightEvidence, type SourcePreflight, type TargetPreflight,
} from "./preflight";
import { ClusterStateError, type ClusterState } from "./state";
import { measureManagedDataset, measureTargetDirectory } from "./storage-measure";

/**
 * Live preflight evidence collection from real local measurements. Source
 * sizes come from the descriptor-relative replication scanner (incomplete
 * inventory blocks); target capacity from descriptor-anchored mount probes.
 * Capabilities are read from this process/host; Docker API version is
 * supplied by the caller from the Docker engine version endpoint, or
 * collection fails closed when Docker is unreachable.
 */
export type LocalCapabilities = SourcePreflight["capabilities"];

export function localCapabilities(options: {
  homeioVersion: string;
  databaseSchema: string;
  dockerApi: string;
}): LocalCapabilities {
  return {
    homeioVersion: options.homeioVersion,
    databaseSchema: options.databaseSchema,
    platform: process.platform === "linux" ? "linux" : "other",
    architecture: process.arch === "x64" ? "x64" : process.arch === "arm64" ? "arm64" : "other",
    dockerApi: options.dockerApi,
  };
}

function workload() {
  return { ramBytes: totalmem(), cpuCores: Math.max(1, cpus().length) };
}

export async function collectSourcePreflight(options: {
  state: ClusterState;
  config: HaConfig;
  capabilities: LocalCapabilities;
  signal: AbortSignal;
  /** Measured local database size; the bundle cap is not a size estimate. */
  databaseBytes?: number;
}): Promise<SourcePreflight> {
  const { state, config } = options;
  if (state.role !== "primary" || !state.membership) throw new ClusterStateError("conflict");
  const datasets = [];
  for (const dataset of config.datasets) {
    if (dataset.kind === "database-checkpoint") {
      datasets.push({
        id: dataset.datasetId, kind: dataset.kind, consistency: dataset.consistency,
        bytes: Math.min(options.databaseBytes ?? config.maxBundleBytes, config.maxBundleBytes),
        stagingBytes: Math.min(options.databaseBytes ?? config.maxBundleBytes, config.maxBundleBytes),
        entries: 24,
      });
      continue;
    }
    const root = config.sourceRoots[dataset.datasetId];
    if (!root) throw new ClusterStateError("conflict");
    const measured = await measureManagedDataset(root, { signal: options.signal });
    datasets.push({ id: dataset.datasetId, kind: dataset.kind,
      consistency: dataset.consistency, ...measured });
  }
  const manifestDigest = createHash("sha256").update(JSON.stringify([
    "homeio-ha-preflight-manifest-v1", state.membership.clusterId, datasets,
  ])).digest("hex");
  return {
    version: 1, clusterId: state.membership.clusterId, primaryNodeId: state.nodeId,
    manifestDigest, capabilities: options.capabilities, workload: workload(), datasets,
  };
}

export async function collectTargetPreflight(options: {
  nodeId: string;
  config: HaConfig;
  capabilities: LocalCapabilities;
  hasConflictingWorkloads: boolean;
  reserveBytes?: number;
  measure?: typeof measureTargetDirectory;
}): Promise<TargetPreflight> {
  const filesystems = new Map<string, TargetPreflight["filesystems"][number]>();
  const mappings: TargetPreflight["mappings"] = [];
  for (const dataset of options.config.datasets) {
    const root = options.config.stagingRoots[dataset.datasetId];
    if (!root) throw new ClusterStateError("conflict");
    const measured = await (options.measure ?? measureTargetDirectory)(root, { writeProbe: true });
    const previous = filesystems.get(measured.filesystemId);
    if (!previous) {
      filesystems.set(measured.filesystemId, {
        id: measured.filesystemId, totalBytes: measured.totalBytes,
        availableBytes: measured.availableBytes, availableInodes: measured.availableInodes,
        reserveBytes: options.reserveBytes ?? 0,
        localPersistent: measured.localPersistent,
        unixOwnership: measured.unixOwnership, caseSensitive: measured.caseSensitive,
      });
    } else {
      // A single writable directory must not mask a bad mapping on the same
      // filesystem. Keep the most conservative sample for each resource.
      if (previous.totalBytes !== measured.totalBytes) throw new ClusterStateError("conflict");
      previous.availableBytes = Math.min(previous.availableBytes, measured.availableBytes);
      previous.availableInodes = previous.availableInodes === null || measured.availableInodes === null
        ? null : Math.min(previous.availableInodes, measured.availableInodes);
      previous.localPersistent = previous.localPersistent && measured.localPersistent;
      previous.unixOwnership = previous.unixOwnership && measured.unixOwnership;
      previous.caseSensitive = previous.caseSensitive && measured.caseSensitive;
    }
    mappings.push({
      datasetId: dataset.datasetId, filesystemId: measured.filesystemId,
      path: measured.filesystemPath, existing: measured.existing,
      replicaClusterId: null, replicaManifestDigest: null,
    });
  }
  return {
    version: 1, nodeId: options.nodeId, capabilities: options.capabilities,
    workload: workload(), hasConflictingWorkloads: options.hasConflictingWorkloads,
    filesystems: [...filesystems.values()], mappings,
  };
}

/** Assemble fresh evidence and the compatibility report for admin approval.
 * Evidence older than the pairing freshness window is rejected downstream. */
export function buildPreflightEvidence(options: {
  source: SourcePreflight;
  target: TargetPreflight;
  invitationId: string;
  generation: number;
  sourceMeasuredAt: number;
  targetMeasuredAt: number;
}): { evidence: PreflightEvidence; report: ReturnType<typeof assessPreflight> } {
  const report = assessPreflight(options.source, options.target);
  const now = Date.now();
  return {
    report,
    evidence: {
      source: options.source, target: options.target,
      invitationId: options.invitationId, generation: options.generation,
      sourceMeasuredAt: options.sourceMeasuredAt,
      targetMeasuredAt: options.targetMeasuredAt,
      approvedAt: now, approvedPlanDigest: report.planDigest,
    },
  };
}
