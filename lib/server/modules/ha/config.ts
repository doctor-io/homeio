import "server-only";

import { mkdir } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { z } from "zod";
import { logServerAction } from "@/lib/server/logging/logger";
import { reconcileHaConfigDatasets, type HaDatasetRoots } from "./dataset-plan";
import { HaActionError } from "./action-error";
import { LocalRecordStore } from "./local-record";
import { parsePrivateEndpoint } from "./private-endpoint";
import { ClusterStateError } from "./state";

/**
 * Durable node-local HA configuration, written only by an elevated admin.
 * Contains no secrets: peer endpoint, dataset roots/plans and digests.
 * Automatic failover is a literal false — it cannot be enabled until a safe
 * fencing/quorum design exists.
 */
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const datasetId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/);
const absolutePath = z.string().refine(value => isAbsolute(value) && value !== "/");

export const haConfigSchema = z.strictObject({
  version: z.literal(1),
  peerEndpoint: z.strictObject({ host: z.string(), port: z.number().int().min(1).max(65535) }),
  /** This node's own private endpoint (control/status/recipient + dataset
   * listeners bind here). Optional for configs saved before it existed;
   * HOMEIO_HA_LISTEN_HOST + peer port is the fallback. */
  localEndpoint: z.strictObject({ host: z.string(), port: z.number().int().min(1).max(65535) }).optional(),
  photoEmbeddingDimensions: z.strictObject({
    face: z.number().int().positive().max(100000).optional(),
    clip: z.number().int().positive().max(100000).optional(),
  }).optional(),
  peerNodeId: z.uuid(),
  datasets: z.array(z.strictObject({
    datasetId,
    kind: z.enum(["files", "stack", "database-checkpoint"]),
    consistency: z.enum(["quiesced", "logical-dump"]),
    maxSpoolBytes: z.number().int().positive().max(256 * 1024 * 1024),
  })).min(1).max(512),
  sourceRoots: z.record(datasetId, absolutePath),
  stagingRoots: z.record(datasetId, absolutePath),
  planDigest: digest,
  layoutDigest: digest,
  maxBundleBytes: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  rateBytesPerSecond: z.number().int().min(64 * 1024).max(128 * 1024 * 1024).optional(),
  replicationIntervalMinutes: z.number().int().min(1).max(24 * 60).nullable(),
  /** 1 once the 2-minute default migration has run (see below), so a
   * later deliberate 15-minute choice is never migrated again. */
  replicationIntervalVersion: z.literal(1).optional(),
  automaticFailover: z.literal(false),
}).superRefine((config, ctx) => {
  try { parsePrivateEndpoint(config.peerEndpoint); }
  catch { ctx.addIssue({ code: "custom", message: "peerEndpoint must be a private address" }); }
  if (config.localEndpoint) {
    try { parsePrivateEndpoint(config.localEndpoint); }
    catch { ctx.addIssue({ code: "custom", message: "localEndpoint must be a private address" }); }
  }
  const ids = config.datasets.map(d => d.datasetId);
  if (new Set(ids).size !== ids.length) {
    ctx.addIssue({ code: "custom", message: "duplicate dataset" });
  }
  if (config.datasets.filter(d => d.kind === "database-checkpoint").length !== 1) {
    ctx.addIssue({ code: "custom", message: "exactly one database-checkpoint dataset is required" });
  }
  for (const dataset of config.datasets) {
    if (dataset.consistency !== (dataset.kind === "database-checkpoint" ? "logical-dump" : "quiesced")) {
      ctx.addIssue({ code: "custom", message: "invalid dataset consistency" });
    }
    if (dataset.kind !== "database-checkpoint" && !config.sourceRoots[dataset.datasetId]) {
      ctx.addIssue({ code: "custom", message: `missing source root for ${dataset.datasetId}` });
    }
    if (!config.stagingRoots[dataset.datasetId]) {
      ctx.addIssue({ code: "custom", message: `missing staging root for ${dataset.datasetId}` });
    }
  }
  if (config.peerEndpoint.port + config.datasets.length > 65535) {
    ctx.addIssue({ code: "custom", message: "not enough dataset listener ports" });
  }
  const roots = [...Object.values(config.sourceRoots), ...Object.values(config.stagingRoots)].map(root => resolve(root));
  if (roots.includes("/") || new Set(roots).size !== roots.length) {
    ctx.addIssue({ code: "custom", message: "dataset roots must be distinct and non-root" });
  }
  for (const a of roots) {
    for (const b of roots) {
      if (a !== b && (a.startsWith(b + "/") || b.startsWith(a + "/"))) {
        ctx.addIssue({ code: "custom", message: "dataset roots must not overlap" });
        return;
      }
    }
  }
});
export type HaConfig = z.infer<typeof haConfigSchema>;

/** Scheduled checkpoint cadence for a newly configured cluster. Replication
 * is incremental (unchanged files are reused from the previous verified
 * checkpoint), so copying every 2 minutes bounds data loss on failover to
 * roughly the last 2 minutes without re-sending the whole dataset. The
 * operator can choose any whole minute from 1 to 60, or Off (manual only).
 * `null` in a saved config is an explicit manual-only opt-out and is never
 * silently replaced. */
export const DEFAULT_REPLICATION_INTERVAL_MINUTES = 2;
export const MIN_REPLICATION_INTERVAL_MINUTES = 1;
export const MAX_REPLICATION_INTERVAL_MINUTES = 60;

/** Plain validation for a newly chosen interval (UI/API). Saved legacy
 * values above 60 still parse (config schema) and are migrated below. */
export function isValidReplicationIntervalMinutes(
  value: unknown,
): value is number | null {
  return value === null ||
    (typeof value === "number" && Number.isInteger(value) &&
      value >= MIN_REPLICATION_INTERVAL_MINUTES &&
      value <= MAX_REPLICATION_INTERVAL_MINUTES);
}

/** One-time migration for setups saved before the 2-minute default: the
 * old 15-minute default becomes 2 minutes, and any legacy interval over
 * the new 60-minute maximum becomes 60. A deliberate later choice is
 * stamped replicationIntervalVersion=1 and never migrated again. */
export function migrateReplicationInterval(config: HaConfig): HaConfig | null {
  if (config.replicationIntervalVersion === 1) return null;
  const current = config.replicationIntervalMinutes;
  const migrated = current === 15
    ? DEFAULT_REPLICATION_INTERVAL_MINUTES
    : current !== null && current > MAX_REPLICATION_INTERVAL_MINUTES
      ? MAX_REPLICATION_INTERVAL_MINUTES
      : current;
  return {
    ...config,
    replicationIntervalMinutes: migrated,
    replicationIntervalVersion: 1,
  };
}

/** Resolve the interval to save: an explicitly requested value (including
 * `null` for manual-only) wins, then the interval already saved on this
 * node (so re-running setup never overrides a chosen cadence or opt-out),
 * then the scheduled default for a first-time configuration. */
export function resolveReplicationIntervalMinutes(input: {
  requested?: number | null;
  existing?: number | null;
}): number | null {
  if (input.requested !== undefined) return input.requested;
  if (input.existing !== undefined) return input.existing;
  return DEFAULT_REPLICATION_INTERVAL_MINUTES;
}

export function parseHaConfig(input: unknown): HaConfig {
  const result = haConfigSchema.safeParse(input);
  if (!result.success) throw new ClusterStateError("invalid");
  return result.data;
}

export class HaConfigStore {
  private readonly record: LocalRecordStore<HaConfig>;
  constructor(directory: string) {
    this.record = new LocalRecordStore(directory, "config.json", parseHaConfig);
  }
  async load(): Promise<HaConfig | null> {
    try { return await this.record.load(); }
    catch (error) {
      if ((error as ClusterStateError).code === "missing") return null;
      throw error;
    }
  }
  async save(config: unknown): Promise<HaConfig> {
    // Migrate on every save path, not only on load: a legacy setup
    // (old 15-minute default, no version stamp) re-saved through setup
    // or the expert form must become the 2-minute default instead of
    // being stamped as a deliberate 15-minute choice forever.
    const parsed = migrateReplicationInterval(parseHaConfig(config)) ??
      parseHaConfig(config);
    // Update first: initialize() returns the EXISTING record when the
    // directory already exists, which silently kept the first-saved
    // config forever (stale endpoints reappeared after restart despite
    // "Configuration saved"). Only a missing record initializes.
    try {
      return await this.record.update(() => parsed);
    } catch (error) {
      if ((error as ClusterStateError).code !== "missing") throw error;
      return this.record.initialize(() => parsed);
    }
  }
}

/**
 * Load the saved setup, upgrading it in place first when it predates
 * automatic app folders: an already-approved pair gains the app stacks
 * and app data folders on both computers (each upgrades its own saved
 * setup the same way) without joining again. See dataset-plan.ts.
 */
export async function loadReconciledHaConfig(
  store: HaConfigStore,
  roots: HaDatasetRoots,
): Promise<HaConfig | null> {
  const loaded = await store.load();
  if (!loaded) return null;
  const migrated = migrateReplicationInterval(loaded);
  const config = migrated ?? loaded;
  const reconciled = reconcileHaConfigDatasets(config, roots);
  if (!reconciled) {
    return migrated ? store.save(migrated) : config;
  }
  for (const root of [
    ...Object.values(reconciled.config.sourceRoots),
    ...Object.values(reconciled.config.stagingRoots),
  ]) {
    await mkdir(root, { recursive: true }).catch(() => {
      throw new HaActionError(
        `Homeio could not create or open the folder ${root}, which it needs to copy ` +
        "apps and files to the backup computer. Check the folder exists and belongs " +
        "to Homeio, then try again.",
        [], 409,
      );
    });
  }
  const saved = await store.save(reconciled.config);
  logServerAction({
    level: "info", layer: "service", action: "settings.ha.config.upgrade",
    status: "success",
    message: "Saved backup-computer setup upgraded: app stacks and app data " +
      "folders are now copied to the backup computer too.",
    meta: { added: reconciled.added.join(",") },
  });
  return saved;
}
