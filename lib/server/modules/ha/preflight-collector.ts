import "server-only";

import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { cpus, totalmem } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import yaml from "js-yaml";
import type { HaConfig } from "./config";
import {
  assessPreflight, type ExternalDependency, type PreflightEvidence,
  type SourcePreflight, type TargetPreflight,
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

/**
 * External-dependency scan: app data that would silently not follow a
 * failover because it lives outside the replicated dataset roots — writable
 * (or data-bearing read-only) bind mounts, Docker named/external/anonymous
 * volumes, env files, and database connections pointing at hosts that are
 * not services in the same compose stack. Blocking findings stop admission
 * and sync; warnings are only for truly stateless references (system
 * timezone files, devices, external networks, build contexts). Reasons are
 * plain and secret-free: paths and hostnames only, never env values.
 */
export type ExternalScanApp = {
  appId: string;
  composePath: string;
  /** null = compose file unreadable/missing: blocks, never assumed empty. */
  composeContent: string | null;
  env: Record<string, string>;
};
export type ExternalScanOptions = {
  replicatedRoots: string[];
  apps: ExternalScanApp[];
  /** Read a small text file (env_file); null when unreadable. Live only. */
  readTextFile?: (path: string) => string | null;
  /** Canonicalize a path (symlinks) before the inside-root check. */
  resolvePath?: (path: string) => string;
};

const STATELESS_SYSTEM_FILES = new Set([
  "/etc/localtime", "/etc/timezone", "/etc/hosts", "/etc/resolv.conf",
  "/etc/ssl/certs", "/etc/ca-certificates", "/usr/share/zoneinfo",
]);
const DATABASE_SCHEMES = new Set([
  "postgres", "postgresql", "mysql", "mariadb", "mongodb", "mongodb+srv",
  "redis", "rediss", "amqp", "amqps", "kafka", "cassandra", "couchdb",
  "elasticsearch", "influxdb", "clickhouse", "mssql", "sqlserver", "oracle",
]);
const DATABASE_HOST_KEY = /(^|_)(DATABASE|DB|POSTGRES|POSTGRESQL|MYSQL|MARIADB|MONGO|MONGODB|REDIS|CACHE|QUEUE|BROKER|AMQP|RABBITMQ|KAFKA|ELASTICSEARCH|INFLUXDB|CLICKHOUSE)_?(HOST|HOSTNAME|ADDR|ADDRESS|ENDPOINT|SERVER)$/i;
const DATABASE_URL_KEY = /(DATABASE|DB|POSTGRES|MYSQL|MARIADB|MONGO|REDIS|AMQP|DSN|CONNECTION_STRING)/i;

function withinRoot(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

type Interpolation = { value: string } | { unresolved: string };
function interpolate(raw: string, env: Record<string, string>): Interpolation {
  let unresolved: string | null = null;
  const value = raw.replace(/\$\$|\$\{([A-Za-z_][A-Za-z0-9_]*)(?:(:?[-+?])([^}]*))?\}|\$([A-Za-z_][A-Za-z0-9_]*)/g,
    (match, braced?: string, op?: string, arg?: string, bare?: string) => {
      if (match === "$$") return "$";
      const name = braced ?? bare ?? "";
      const current = env[name];
      if (op === ":-" || op === "-") {
        return current !== undefined && (op === "-" || current !== "") ? current : arg ?? "";
      }
      if (op === ":+" || op === "+") {
        return current !== undefined && (op === "+" || current !== "") ? arg ?? "" : "";
      }
      if (current === undefined) { unresolved = name; return match; }
      return current;
    });
  return unresolved ? { unresolved } : { value };
}

function parseEnvText(content: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of content.split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    env[match[1]] = value;
  }
  return env;
}

type Dep = ExternalDependency;
function dep(app: ExternalScanApp, service: string, field: string,
  kind: Dep["kind"], severity: Dep["severity"], reason: string): Dep {
  return { appId: app.appId, service, field, kind, severity,
    reason: reason.slice(0, 512) };
}

export function scanExternalDependencies(options: ExternalScanOptions): ExternalDependency[] {
  const resolvePath = options.resolvePath ?? ((path: string) => path);
  const roots = options.replicatedRoots.map(root => resolvePath(resolve(root)));
  const inside = (path: string) => roots.some(root => withinRoot(root, resolvePath(path)));
  const findings: ExternalDependency[] = [];

  for (const app of options.apps) {
    const composeDir = dirname(app.composePath);
    if (!inside(resolve(app.composePath))) {
      findings.push(dep(app, app.appId, "composePath", "config-file", "block",
        `${app.appId}'s compose file ${app.composePath} is outside the folders Homeio copies to the backup computer, ` +
        "so the backup computer would not have it. Move the app into the copied folders, then try again."));
    }
    if (app.composeContent === null) {
      findings.push(dep(app, app.appId, "composePath", "unreadable-compose", "block",
        `${app.appId}'s compose file could not be read, so its mounts and database ` +
        "connections cannot be checked. Fix the file, then try again."));
      continue;
    }
    let parsed: Record<string, unknown> | null = null;
    try {
      const loaded = yaml.load(app.composeContent) as unknown;
      if (loaded && typeof loaded === "object" && !Array.isArray(loaded)) {
        parsed = loaded as Record<string, unknown>;
      }
    } catch { parsed = null; }
    const services = parsed?.services;
    if (!parsed || !services || typeof services !== "object" || Array.isArray(services)) {
      findings.push(dep(app, app.appId, "composePath", "unreadable-compose", "block",
        `${app.appId}'s compose file could not be parsed, so its mounts and database ` +
        "connections cannot be checked. Fix the file, then try again."));
      continue;
    }
    const serviceNames = new Set(Object.keys(services as Record<string, unknown>));
    const topVolumes = (parsed.volumes && typeof parsed.volumes === "object" &&
      !Array.isArray(parsed.volumes))
      ? parsed.volumes as Record<string, unknown> : {};
    const topNetworks = (parsed.networks && typeof parsed.networks === "object" &&
      !Array.isArray(parsed.networks))
      ? parsed.networks as Record<string, unknown> : {};
    // Interpolation env: stack .env under the recorded stack env.
    const dotEnv = options.readTextFile?.(join(composeDir, ".env"));
    const env: Record<string, string> = { AppID: app.appId,
      ...(dotEnv ? parseEnvText(dotEnv) : {}), ...app.env };

    const checkHost = (service: string, field: string, host: string, what: string) => {
      const clean = host.replace(/^\[|\]$/g, "").toLowerCase();
      if (!clean || serviceNames.has(clean)) return;
      findings.push(dep(app, service, field, "external-database", "block",
        `${app.appId} service ${service} connects to ${what} at ${clean}, which is not a ` +
        "service in its own app. That data is not copied and would not be on the backup computer; " +
        "move the database into the app, or accept it stays on this computer."));
    };
    const checkEnvValue = (service: string, key: string, rawValue: string) => {
      const field = `environment.${key}`;
      const interpolated = interpolate(rawValue, env);
      if ("unresolved" in interpolated) {
        if (DATABASE_URL_KEY.test(key) || DATABASE_HOST_KEY.test(key)) {
          findings.push(dep(app, service, field, "unresolved", "block",
            `${app.appId} service ${service} sets ${key} from $${interpolated.unresolved}, ` +
            "which Homeio cannot work out, so it cannot tell whether the database " +
            "would be copied to the backup computer."));
        }
        return;
      }
      const value = interpolated.value.trim();
      if (!value) return;
      const urlMatch = value.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#]*)/);
      if (urlMatch && DATABASE_SCHEMES.has(urlMatch[1].toLowerCase())) {
        const authority = urlMatch[2].split("@").at(-1) ?? "";
        const host = authority.startsWith("[")
          ? authority.slice(0, authority.indexOf("]") + 1)
          : authority.split(":")[0];
        checkHost(service, field, host, `a ${urlMatch[1].toLowerCase()} database`);
        return;
      }
      if (DATABASE_HOST_KEY.test(key)) {
        checkHost(service, field, value.split(":")[0].split("/")[0], "a database");
      }
    };

    for (const [service, rawConfig] of Object.entries(services as Record<string, unknown>)) {
      const config = (rawConfig && typeof rawConfig === "object" && !Array.isArray(rawConfig))
        ? rawConfig as Record<string, unknown> : {};
      // Volumes / bind mounts.
      const volumes = Array.isArray(config.volumes) ? config.volumes : [];
      volumes.forEach((entry, index) => {
        const field = `volumes[${index}].source`;
        let source: string | null = null;
        let target = "";
        let readOnly = false;
        let type: string | null = null;
        if (typeof entry === "string") {
          const parts = entry.split(":");
          if (parts.length === 1) { target = parts[0]; }
          else {
            source = parts[0];
            target = parts[1] ?? "";
            readOnly = (parts[2] ?? "").split(",").includes("ro");
          }
        } else if (entry && typeof entry === "object") {
          const item = entry as Record<string, unknown>;
          type = typeof item.type === "string" ? item.type : null;
          source = typeof item.source === "string" ? item.source : null;
          target = typeof item.target === "string" ? item.target : "";
          readOnly = item.read_only === true;
        }
        if (type === "tmpfs" || target === "/tmp" || target.startsWith("/tmp/") ||
            target === "/run" || target.startsWith("/run/")) return;
        if (source === null || source === "") {
          findings.push(dep(app, service, field, "named-volume", "block",
            `${app.appId} service ${service} keeps data in an anonymous Docker volume at ` +
            `${target || "an unnamed path"}, which is not copied and would not ` +
            "be on the backup computer. Use a folder inside the copied folders instead."));
          return;
        }
        const interpolated = interpolate(source, env);
        if ("unresolved" in interpolated) {
          findings.push(dep(app, service, field, "unresolved", "block",
            `${app.appId} service ${service} mounts $${interpolated.unresolved} at ${target}, ` +
            "which Homeio cannot work out, so it cannot tell whether that data " +
            "would be copied to the backup computer."));
          return;
        }
        const resolvedSource = interpolated.value;
        const isPath = resolvedSource.startsWith("/") || resolvedSource.startsWith("./") ||
          resolvedSource.startsWith("../") || resolvedSource === "." || resolvedSource === ".." ||
          resolvedSource.startsWith("~/") || resolvedSource.includes("/");
        if (!isPath || type === "volume") {
          const declared = topVolumes[resolvedSource];
          const external = Boolean(declared && typeof declared === "object" &&
            (declared as Record<string, unknown>).external);
          findings.push(dep(app, service, field,
            external ? "external-volume" : "named-volume", "block",
            `${app.appId} service ${service} keeps data in the Docker volume ` +
            `"${resolvedSource}" at ${target}, which lives outside the copied ` +
            "folders and would not be on the backup computer. Use a folder inside the " +
            "copied folders instead."));
          return;
        }
        const absolute = resolvedSource.startsWith("~/")
          ? resolve(env.HOME ?? "~", resolvedSource.slice(2))
          : resolve(composeDir, resolvedSource);
        if (inside(absolute)) return;
        if (readOnly && STATELESS_SYSTEM_FILES.has(absolute)) {
          findings.push(dep(app, service, field, "bind-mount", "warning",
            `${app.appId} service ${service} reads ${absolute} at ${target}; it is not ` +
            "copied, so the backup computer's own copy will be used after switching."));
          return;
        }
        findings.push(dep(app, service, field, "bind-mount", "block",
          `${app.appId} service ${service} mounts ${absolute} at ${target}, which is ` +
          "outside the folders Homeio copies to the backup computer, so that data would not be on the backup computer " +
          "after switching. Move it inside the copied folders, or move the app so its " +
          "folder is copied."));
      });
      // env_file: config/secrets must follow; contents are scanned for DB hosts.
      const envFiles = config.env_file === undefined ? []
        : Array.isArray(config.env_file) ? config.env_file : [config.env_file];
      envFiles.forEach((entry, index) => {
        const field = `env_file[${index}]`;
        const rawPath = typeof entry === "string" ? entry
          : entry && typeof entry === "object" &&
            typeof (entry as Record<string, unknown>).path === "string"
            ? (entry as Record<string, unknown>).path as string : null;
        if (!rawPath) return;
        const interpolated = interpolate(rawPath, env);
        if ("unresolved" in interpolated) {
          findings.push(dep(app, service, field, "unresolved", "block",
            `${app.appId} service ${service} loads an env file from ` +
            `$${interpolated.unresolved}, which Homeio cannot work out.`));
          return;
        }
        const absolute = resolve(composeDir, interpolated.value);
        if (!inside(absolute)) {
          findings.push(dep(app, service, field, "env-file", "block",
            `${app.appId} service ${service} loads settings from ${absolute}, which is ` +
            "outside the folders Homeio copies to the backup computer, so the backup computer would not have them " +
            "after switching."));
          return;
        }
        const content = options.readTextFile?.(absolute);
        if (content) {
          for (const [key, value] of Object.entries(parseEnvText(content))) {
            checkEnvValue(service, key, value);
          }
        }
      });
      // Environment: map or list form.
      const environment = config.environment;
      if (Array.isArray(environment)) {
        for (const entry of environment) {
          if (typeof entry !== "string") continue;
          const eq = entry.indexOf("=");
          if (eq > 0) checkEnvValue(service, entry.slice(0, eq), entry.slice(eq + 1));
          else if (env[entry] !== undefined) checkEnvValue(service, entry, env[entry]);
        }
      } else if (environment && typeof environment === "object") {
        for (const [key, value] of Object.entries(environment as Record<string, unknown>)) {
          if (value !== null && value !== undefined) checkEnvValue(service, key, String(value));
        }
      }
      // Devices and external networks are stateless but host-bound: warn.
      const devices = Array.isArray(config.devices) ? config.devices : [];
      devices.forEach((entry, index) => {
        if (typeof entry !== "string") return;
        findings.push(dep(app, service, `devices[${index}]`, "device", "warning",
          `${app.appId} service ${service} uses host device ${entry.split(":")[0]}, ` +
          "which the backup computer may not have after switching."));
      });
      const networks = config.networks;
      const networkNames = Array.isArray(networks) ? networks
        : networks && typeof networks === "object" ? Object.keys(networks) : [];
      for (const name of networkNames) {
        if (typeof name !== "string") continue;
        const declared = topNetworks[name];
        if (declared && typeof declared === "object" &&
            (declared as Record<string, unknown>).external) {
          findings.push(dep(app, service, "networks", "external-network", "warning",
            `${app.appId} service ${service} joins the external Docker network ` +
            `"${name}", which the backup computer will not have after switching.`));
        }
      }
      // Build context outside replication: the standby may be unable to rebuild.
      const build = config.build;
      const buildContext = typeof build === "string" ? build
        : build && typeof build === "object" &&
          typeof (build as Record<string, unknown>).context === "string"
          ? (build as Record<string, unknown>).context as string : null;
      if (buildContext && !/^(https?:|git@)/.test(buildContext)) {
        const interpolated = interpolate(buildContext, env);
        if (!("unresolved" in interpolated)) {
          const absolute = resolve(composeDir, interpolated.value);
          if (!inside(absolute)) {
            findings.push(dep(app, service, "build.context", "build-context", "warning",
              `${app.appId} service ${service} builds from ${absolute}, which is outside ` +
              "the copied folders; the backup computer may be unable to rebuild it."));
          }
        }
      }
    }
    // Top-level configs/secrets files must follow too.
    for (const section of ["configs", "secrets"] as const) {
      const entries = parsed[section];
      if (!entries || typeof entries !== "object" || Array.isArray(entries)) continue;
      for (const [name, raw] of Object.entries(entries as Record<string, unknown>)) {
        if (!raw || typeof raw !== "object") continue;
        const file = (raw as Record<string, unknown>).file;
        if (typeof file !== "string") continue;
        const interpolated = interpolate(file, env);
        if ("unresolved" in interpolated) continue;
        const absolute = resolve(composeDir, interpolated.value);
        if (!inside(absolute)) {
          findings.push(dep(app, app.appId, `${section}.${name}.file`, "config-file", "block",
            `${app.appId} reads ${section.slice(0, -1)} "${name}" from ${absolute}, which ` +
            "is outside the folders Homeio copies to the backup computer, so the backup computer would not have it " +
            "after switching."));
        }
      }
    }
  }
  return findings.slice(0, 512);
}

function readSmallTextFile(path: string): string | null {
  try {
    if (statSync(path).size > 1024 * 1024) return null;
    return readFileSync(path, "utf8");
  } catch { return null; }
}

function canonicalPath(path: string): string {
  try { return realpathSync(path); } catch { return path; }
}

/** Live scan from the installed-stack inventory. A failed inventory read
 * throws (collection fails closed); per-app compose problems are blocking
 * findings with field-level reasons. */
export async function collectExternalDependencies(
  config: HaConfig,
): Promise<ExternalDependency[]> {
  const { listInstalledStacksFromDb } = await import(
    "@/lib/server/modules/apps/stacks-repository");
  const { resolveInstalledComposePath } = await import(
    "@/lib/server/modules/apps/installed-compose-path");
  const stacks = await listInstalledStacksFromDb();
  const apps = stacks
    .filter(stack => stack.status === "installed" || stack.status === "error")
    .map(stack => {
      const composePath = resolveInstalledComposePath({
        appId: stack.appId, composePath: stack.composePath, stackName: stack.stackName,
      });
      return {
        appId: stack.appId, composePath,
        composeContent: readSmallTextFile(composePath),
        env: { ...(process.env.HOME ? { HOME: process.env.HOME } : {}), ...stack.env },
      };
    });
  return scanExternalDependencies({
    replicatedRoots: Object.values(config.sourceRoots),
    apps, readTextFile: readSmallTextFile, resolvePath: canonicalPath,
  });
}

/** Plain field-level reasons for blocking findings, for sync/admission errors. */
export function externalDependencyBlockers(
  dependencies: ExternalDependency[],
): ExternalDependency[] {
  return dependencies.filter(dep => dep.severity === "block");
}

export async function collectSourcePreflight(options: {
  state: ClusterState;
  config: HaConfig;
  capabilities: LocalCapabilities;
  signal: AbortSignal;
  /** Measured local database size; the bundle cap is not a size estimate. */
  databaseBytes?: number;
  /** Injectable for tests; defaults to the live installed-stack scan. */
  scanExternal?: (config: HaConfig) => Promise<ExternalDependency[]>;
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
  const externalDependencies = await (options.scanExternal ?? collectExternalDependencies)(config);
  const manifestDigest = createHash("sha256").update(JSON.stringify([
    "homeio-ha-preflight-manifest-v1", state.membership.clusterId, datasets,
    externalDependencies,
  ])).digest("hex");
  return {
    version: 1, clusterId: state.membership.clusterId, primaryNodeId: state.nodeId,
    manifestDigest, capabilities: options.capabilities, workload: workload(), datasets,
    externalDependencies,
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

/** Blocking external dependencies with plain field-level reasons. Thrown
 * before sync/switchover quiesce so nothing is stopped or copied while
 * app data would silently stay behind. */
export class HaExternalDependencyError extends Error {
  readonly code = "ha_external_dependencies";
  readonly status = 409;
  readonly statusCode = 409;
  constructor(readonly dependencies: ExternalDependency[]) {
    const shown = dependencies.slice(0, 3).map(dep => dep.reason).join(" ");
    const more = dependencies.length > 3
      ? ` There are ${dependencies.length - 3} more problems like this.`
      : "";
    super("Copying stopped before anything changed, because some app data would " +
      `not be on the backup computer. ${shown}${more}`);
    this.name = "HaExternalDependencyError";
  }
}
