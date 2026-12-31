import "server-only";

import { createHash } from "node:crypto";
import { z } from "zod";
import { ClusterStateError } from "./state";

const GIB = 1024 ** 3;
const MAX_DATASETS = 512;
const identifier = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/);
const bytes = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const id = z.uuid();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const version = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,127}$/);
const api = z.string().regex(/^\d{1,3}\.\d{1,3}$/);
const capability = z.strictObject({
  homeioVersion: version, databaseSchema: version, platform: z.enum(["linux", "other"]),
  architecture: z.enum(["x64", "arm64", "other"]), dockerApi: api,
});
const workload = z.strictObject({ ramBytes: bytes, cpuCores: z.number().finite().positive().max(1024) });
const dataset = z.strictObject({
  id: identifier, kind: z.enum(["files", "stack", "database-checkpoint"]),
  consistency: z.enum(["quiesced", "logical-dump", "unsupported"]),
  bytes, stagingBytes: bytes, entries: bytes,
});
/** App data/dependencies that live outside the replicated datasets and so
 * would silently not follow a failover (external bind mounts, Docker named
 * volumes, external databases, env files). Collected on the primary from
 * each app's compose file; `reason` is a plain, secret-free explanation.
 * Absent means the scan never ran and admission blocks (fail closed). */
const externalDependency = z.strictObject({
  appId: identifier, service: identifier,
  field: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._[\]-]{0,127}$/),
  kind: z.enum(["bind-mount", "named-volume", "external-volume", "external-database",
    "env-file", "device", "external-network", "build-context", "config-file",
    "unresolved", "unreadable-compose"]),
  severity: z.enum(["block", "warning"]),
  reason: z.string().min(1).max(512).refine(value => !/[\x00-\x1f\x7f]/.test(value)),
});
const sourceSchema = z.strictObject({
  version: z.literal(1), clusterId: id, primaryNodeId: id,
  manifestDigest: digest, capabilities: capability, workload,
  datasets: z.array(dataset).min(1).max(MAX_DATASETS),
  externalDependencies: z.array(externalDependency).max(MAX_DATASETS).optional(),
});
const mount = z.strictObject({
  id: identifier, totalBytes: bytes, availableBytes: bytes, availableInodes: bytes.nullable(),
  reserveBytes: bytes, localPersistent: z.boolean(), unixOwnership: z.boolean(), caseSensitive: z.boolean(),
}).refine(value => value.availableBytes <= value.totalBytes && value.totalBytes > 0);
function safeRelativePath(path: string) {
  return path.length <= 1024 && !path.includes("\\") && !/[\x00-\x1f\x7f]/.test(path) &&
    path.split("/").every(component => component.length > 0 && component !== "." && component !== "..");
}
const mapping = z.strictObject({
  datasetId: identifier, filesystemId: identifier, path: z.string().refine(safeRelativePath),
  existing: z.enum(["empty", "verified-replica", "unrelated", "unknown"]),
  replicaClusterId: id.nullable(), replicaManifestDigest: digest.nullable(),
});
const targetSchema = z.strictObject({
  version: z.literal(1), nodeId: id, capabilities: capability, workload,
  // A pre-existing standalone installation must be explicitly preserved or
  // evacuated before admission; it is not silently overwritten.
  hasConflictingWorkloads: z.boolean(),
  filesystems: z.array(mount).min(1).max(MAX_DATASETS),
  mappings: z.array(mapping).max(MAX_DATASETS),
});

export function parseSourcePreflight(value: unknown): SourcePreflight { return parse(sourceSchema, value); }
export function parseTargetPreflight(value: unknown): TargetPreflight { return parse(targetSchema, value); }

export type SourcePreflight = z.infer<typeof sourceSchema>;
export type TargetPreflight = z.infer<typeof targetSchema>;
export type PreflightIssueCode =
  | "same-node" | "incompatible-version" | "incompatible-platform"
  | "incompatible-docker" | "insufficient-ram" | "insufficient-cpu" | "existing-workloads"
  | "duplicate-dataset" | "duplicate-filesystem" | "duplicate-mapping" | "unsupported-consistency"
  | "missing-mapping" | "unknown-dataset" | "unknown-filesystem" | "unsupported-filesystem"
  | "overlapping-paths" | "existing-data" | "insufficient-space" | "insufficient-inodes"
  | "inode-availability-unknown" | "near-capacity" | "measurement-overflow"
  | "external-dependency" | "external-dependencies-unchecked";
export type ExternalDependency = z.infer<typeof externalDependency>;
export type PreflightIssue = {
  severity: "block" | "warning";
  code: PreflightIssueCode;
  datasetId?: string;
  filesystemId?: string;
  required?: number;
  available?: number;
  /** Field-level location for external-dependency issues, e.g.
   * "jellyfin.jellyfin.volumes[0].source", with a plain-language message. */
  appId?: string;
  field?: string;
  message?: string;
};
export type FilesystemBudget = {
  filesystemId: string;
  dataBytes: number;
  stagingBytes: number;
  reserveBytes: number;
  availableBytes: number;
  projectedFreeBytes: number;
  entries: number;
};
export type PreflightReport = {
  allowed: boolean;
  digest: string;
  planDigest: string;
  issues: PreflightIssue[];
  filesystems: FilesystemBudget[];
};

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new ClusterStateError("invalid");
  return result.data;
}
function overlap(a: string, b: string): boolean {
  return a === b || a.startsWith(b + "/") || b.startsWith(a + "/");
}
function compareApi(a: string, b: string): number {
  const [aMajor, aMinor] = a.split(".").map(Number);
  const [bMajor, bMinor] = b.split(".").map(Number);
  return aMajor - bMajor || aMinor - bMinor;
}
function max(a: bigint, b: bigint): bigint { return a > b ? a : b; }
const safeMax = BigInt(Number.MAX_SAFE_INTEGER);

type IssueAdder = (code: PreflightIssueCode, details?: Omit<PreflightIssue, "severity" | "code">) => void;
type DatasetMap = Map<string, z.infer<typeof dataset>>;
type FilesystemMap = Map<string, z.infer<typeof mount>>;
type MappingGroups = Map<string, z.infer<typeof mapping>[]>;

function checkCompatibility(source: SourcePreflight, target: TargetPreflight, block: IssueAdder) {
  if (source.primaryNodeId === target.nodeId) block("same-node");
  if (source.capabilities.homeioVersion !== target.capabilities.homeioVersion ||
      source.capabilities.databaseSchema !== target.capabilities.databaseSchema) block("incompatible-version");
  if (source.capabilities.platform !== "linux" || target.capabilities.platform !== "linux" ||
      source.capabilities.architecture === "other" ||
      source.capabilities.architecture !== target.capabilities.architecture) block("incompatible-platform");
  if (compareApi(target.capabilities.dockerApi, source.capabilities.dockerApi) < 0) block("incompatible-docker");
  if (target.workload.ramBytes < source.workload.ramBytes) block("insufficient-ram", {
    required: source.workload.ramBytes, available: target.workload.ramBytes,
  });
  if (target.workload.cpuCores < source.workload.cpuCores) block("insufficient-cpu", {
    required: source.workload.cpuCores, available: target.workload.cpuCores,
  });
  if (target.hasConflictingWorkloads) block("existing-workloads");

}

function checkExternalDependencies(source: SourcePreflight, block: IssueAdder, warn: IssueAdder) {
  if (!source.externalDependencies) {
    block("external-dependencies-unchecked", {
      field: "externalDependencies",
      message: "Apps were not checked for data outside the replicated folders " +
        "(external mounts, Docker volumes, external databases), so admission is blocked " +
        "until preflight is collected again.",
    });
    return;
  }
  for (const dep of source.externalDependencies) {
    const details = {
      appId: dep.appId,
      field: `${dep.appId}.${dep.service}.${dep.field}`,
      message: dep.reason,
    };
    if (dep.severity === "block") block("external-dependency", details);
    else warn("external-dependency", details);
  }
}

function indexInventory(source: SourcePreflight, target: TargetPreflight, block: IssueAdder) {
  const datasets = new Map<string, z.infer<typeof dataset>>();
  for (const item of source.datasets) {
    if (datasets.has(item.id)) block("duplicate-dataset", { datasetId: item.id });
    datasets.set(item.id, item);
    if (item.consistency !== (item.kind === "database-checkpoint" ? "logical-dump" : "quiesced")) block("unsupported-consistency", { datasetId: item.id });
  }
  const filesystems = new Map<string, z.infer<typeof mount>>();
  for (const fs of target.filesystems) {
    if (filesystems.has(fs.id)) block("duplicate-filesystem", { filesystemId: fs.id });
    filesystems.set(fs.id, fs);
  }

  return { datasets, filesystems };
}

function groupMappings(source: SourcePreflight, target: TargetPreflight, datasets: DatasetMap, filesystems: FilesystemMap, block: IssueAdder): MappingGroups {
  const mapped = new Set<string>();
  const grouped = new Map<string, z.infer<typeof mapping>[]>();
  for (const item of target.mappings) {
    const details = { datasetId: item.datasetId, filesystemId: item.filesystemId };
    if (mapped.has(item.datasetId)) block("duplicate-mapping", details);
    mapped.add(item.datasetId);
    if (!datasets.has(item.datasetId)) block("unknown-dataset", details);
    const fs = filesystems.get(item.filesystemId);
    if (!fs) { block("unknown-filesystem", details); continue; }
    if (!fs.localPersistent || !fs.unixOwnership || !fs.caseSensitive) block("unsupported-filesystem", details);
    if (item.existing !== "empty" &&
        !(item.existing === "verified-replica" && item.replicaClusterId === source.clusterId &&
          item.replicaManifestDigest === source.manifestDigest)) block("existing-data", details);
    const group = grouped.get(fs.id) ?? [];
    if (group.some(other => overlap(other.path, item.path))) block("overlapping-paths", details);
    group.push(item);
    grouped.set(fs.id, group);
  }
  for (const item of datasets.values()) if (!mapped.has(item.id)) block("missing-mapping", { datasetId: item.id });

  return grouped;
}

function calculateBudgets(grouped: MappingGroups, datasets: DatasetMap, filesystems: FilesystemMap, block: IssueAdder, warn: IssueAdder): FilesystemBudget[] {
  const budgets: FilesystemBudget[] = [];
  for (const [filesystemId, group] of grouped) {
    const fs = filesystems.get(filesystemId)!;
    let data = 0n, staging = 0n, entries = 0n;
    for (const item of group) {
      const dataset = datasets.get(item.datasetId);
      if (!dataset) continue;
      // Conservative initial sync: never credit existing bytes unless a later
      // verified incremental planner computes an exact reusable delta.
      data += BigInt(dataset.bytes);
      staging += BigInt(dataset.stagingBytes);
      entries += BigInt(dataset.entries);
    }
    const total = BigInt(fs.totalBytes);
    const available = BigInt(fs.availableBytes);
    const reserve = max(BigInt(Math.max(GIB, fs.reserveBytes)), (total + 19n) / 20n);
    const required = data + staging + reserve;
    const projected = available > data + staging ? available - data - staging : 0n;
    if ([data, staging, entries, reserve, required].some(number => number > safeMax)) {
      block("measurement-overflow", { filesystemId });
      continue;
    }
    if (required > available) block("insufficient-space", { filesystemId, required: Number(required), available: fs.availableBytes });
    else if (projected * 100n < total * 15n) warn("near-capacity", { filesystemId, available: Number(projected) });
    // btrfs/zfs allocate inodes dynamically and report none; that is a
    // warning, not a block (entry counts stay bounded by the manifest).
    if (fs.availableInodes === null) warn("inode-availability-unknown", { filesystemId });
    else if (entries > BigInt(fs.availableInodes)) block("insufficient-inodes", {
      filesystemId, required: Number(entries), available: fs.availableInodes,
    });
    budgets.push({ filesystemId, dataBytes: Number(data), stagingBytes: Number(staging),
      reserveBytes: Number(reserve), availableBytes: fs.availableBytes,
      projectedFreeBytes: Number(projected), entries: Number(entries) });
  }
  return budgets;
}

/** Pure admission preflight. Measurements must be collected locally under
 * trusted native adapters, not asserted by an unverified remote request.
 * Recompute after inventory/storage changes and before any transfer; a digest
 * is consent binding, not a durable reservation or proof of ownership. */
export function assessPreflight(sourceInput: unknown, targetInput: unknown): PreflightReport {
  const source = parse(sourceSchema, sourceInput);
  const target = parse(targetSchema, targetInput);
  const issues: PreflightIssue[] = [];
  const block = (code: PreflightIssueCode, details: Omit<PreflightIssue, "severity" | "code"> = {}) =>
    issues.push({ severity: "block", code, ...details });
  const warn = (code: PreflightIssueCode, details: Omit<PreflightIssue, "severity" | "code"> = {}) =>
    issues.push({ severity: "warning", code, ...details });

  checkCompatibility(source, target, block);
  checkExternalDependencies(source, block, warn);
  const { datasets, filesystems } = indexInventory(source, target, block);
  const grouped = groupMappings(source, target, datasets, filesystems, block);
  const budgets = calculateBudgets(grouped, datasets, filesystems, block, warn);
  const hash = (domain: string, value: unknown) => createHash("sha256").update(JSON.stringify([domain, value]), "utf8").digest("hex");
  const fingerprint = hash("homeio/ha/preflight/measurement/v1", [source, target]);
  // Changes to free bytes/inodes require fresh validation but not a different
  // mapping consent. Capacity, membership, manifest, destination, capability
  // or existing-data changes require renewed explicit approval.
  const plan = { ...target, filesystems: target.filesystems.map(fs => ({ ...fs, availableBytes: 0, availableInodes: null })) };
  const planDigest = hash("homeio/ha/preflight/plan/v1", [source, plan]);
  return { allowed: !issues.some(issue => issue.severity === "block"), digest: fingerprint, planDigest, issues, filesystems: budgets };
}

const MAX_PREFLIGHT_AGE = 5 * 60_000;
const CLOCK_TOLERANCE_MS = 30_000;
const timestamp = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const evidenceSchema = z.strictObject({
  source: sourceSchema,
  target: targetSchema,
  invitationId: id,
  generation: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  sourceMeasuredAt: timestamp,
  targetMeasuredAt: timestamp,
  approvedAt: timestamp,
  approvedPlanDigest: digest,
});
export type PreflightEvidence = z.infer<typeof evidenceSchema>;

function fresh(measuredAt: number, now: number, futureTolerance = 0): boolean {
  return measuredAt <= now + futureTolerance && measuredAt >= now - MAX_PREFLIGHT_AGE;
}

/** Re-evaluate authenticated, fresh measurements inside the exact local-admin
 * admission decision. This is not a substitute for authentication of the
 * collector or a storage reservation. Do not accept UI-supplied approval
 * timestamps/digests as proof of admin consent: the workflow owns them. */
export function verifyPreflightApproval(input: unknown, expected: {
  invitationId: string; clusterId: string; primaryNodeId: string;
  targetNodeId: string; generation: number;
}): { planDigest: string; measurementDigest: string } {
  const evidence = parse(evidenceSchema, input);
  const now = Date.now();
  if (evidence.invitationId !== expected.invitationId || evidence.generation !== expected.generation ||
      evidence.source.clusterId !== expected.clusterId || evidence.source.primaryNodeId !== expected.primaryNodeId ||
      evidence.target.nodeId !== expected.targetNodeId ||
      !fresh(evidence.sourceMeasuredAt, now) || !fresh(evidence.targetMeasuredAt, now, CLOCK_TOLERANCE_MS) ||
      !fresh(evidence.approvedAt, now)) throw new ClusterStateError("conflict");
  const report = assessPreflight(evidence.source, evidence.target);
  if (!report.allowed || report.planDigest !== evidence.approvedPlanDigest) throw new ClusterStateError("conflict");
  return {
    planDigest: report.planDigest,
    measurementDigest: createHash("sha256").update(JSON.stringify([
      "homeio/ha/preflight/admission/v1", expected, report.digest,
      evidence.sourceMeasuredAt, evidence.targetMeasuredAt, evidence.approvedAt,
    ]), "utf8").digest("hex"),
  };
}
