import "server-only";

import { setTimeout as delay } from "node:timers/promises";
import { createHash } from "node:crypto";
import { access, mkdir } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { serverEnv } from "@/lib/server/env";
import { pgPool } from "@/lib/server/db/postgres";
import { createCheckpointStaging } from "./checkpoint-staging";
import { verifyCheckpointOffers } from "./checkpoint-offers";
import { assembleCheckpointSet } from "./checkpoint-set";
import { ReplicaCheckpointJournal } from "./checkpoint-journal";
import { createCheckpointReceipt, verifyCheckpointReceipt, type CheckpointReceipt } from "./checkpoint-receipt";
import { databaseValidationDigest, stagingSealDigest, type HaDatasetPlan } from "./coordinator";
import { sendHaControlMessage } from "./control-transport";
import {
  captureDatabaseBundle, readDatabaseBundleManifest, restoreDatabaseBundle,
} from "./database-bundle";
import type { DatasetOffer } from "./dataset-stream";
import { materializeDataset } from "./materialize";
import type { OperationalStatusContext } from "./operational-status";
import type { PhotoCompatibilityCheck, StackCompatibilityCheck } from "./portable-table-adapter";
import type { CheckpointScope, ManifestSummary } from "./replica-manifest";
import { fetchReplicaDataset, startReplicaDatasetListener } from "./replica-transport";
import { ReplicationBudget } from "./resource-budget";
import { createSecretSealer, durableRecipientOpener } from "./secret-envelope";
import type { HaNode } from "./service";
import { provisionStageDatabase, reopenStageDatabase } from "./stage-database";
import { ClusterStateError } from "./state";
import { inspectManagedRoot, measureTargetDirectory } from "./storage-measure";
import { collectSourceInventory, consumeSourceInventory } from "./source-inventory";
import { localDatasetEndpoint, parsePrivateEndpoint, type PrivateEndpoint } from "./private-endpoint";

/**
 * Runtime adapters binding the coordinator ports to the existing HA
 * primitives. All roots/endpoints come from local admin configuration,
 * never from a peer. Dataset roots must be disjoint and locally approved
 * (preflight plan); overlapping roots fail closed in layout binding.
 */
export type HaAdapterConfig = {
  peerEndpoint: PrivateEndpoint;
  localHost: string | undefined;
  /** datasetId -> locally approved source root (primary) */
  sourceRoots: Record<string, string>;
  /** datasetId -> locally approved private staging parent (standby) */
  stagingRoots: Record<string, string>;
  planDigest: string;
  layoutDigest: string;
  maxBundleBytes: number;
  rateBytesPerSecond?: number;
  /** Expected photo embedding dimensions on this node, if photos are used. */
  photoEmbeddingDimensions?: { face?: number; clip?: number };
};

function conflict(): never { throw new ClusterStateError("conflict"); }

export function operationalContext(node: HaNode): OperationalStatusContext {
  return {
    local: node.identity,
    pairing: node.pairing,
    loadState: () => node.stateStore.load(),
    loadMarker: () => node.markerStore.load(),
  };
}

async function privateDir(path: string): Promise<string> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  return path;
}

const INVENTORY_LIMITS = {
  entries: 10_000_000, spoolBytes: 256 * 1024 * 1024,
  bytesPerSecond: 128 * 1024 * 1024, children: 100_000, reserveBytes: 0,
};

/** Source capture: recipient sealer -> encrypted DB bundle -> per-dataset
 * inventories -> checkpoint set -> signed receipt. Caller quiesced first. */
export function captureCheckpointAdapter(node: HaNode, config: HaAdapterConfig) {
  return async (input: {
    scope: CheckpointScope; datasets: HaDatasetPlan[]; signal: AbortSignal;
  }) => {
    const context = operationalContext(node);
    const keyOffer = await sendHaControlMessage({
      ...context, endpoint: config.peerEndpoint, targetNodeId: input.scope.targetNodeId,
      kind: "recipient-offer", payload: input.scope, signal: input.signal,
    });
    const sealer = await createSecretSealer(context, keyOffer, input.scope);
    const summaries: Array<{ datasetId: string; summary: ManifestSummary }> = [];
    try {
      for (const dataset of input.datasets) {
        const spoolPath = await privateDir(
          join(node.paths.spool, input.scope.checkpointId, dataset.datasetId, "spool"),
        );
        const spool = await inspectManagedRoot(spoolPath);
        let sourcePath = config.sourceRoots[dataset.datasetId];
        if (dataset.kind === "database-checkpoint") {
          sourcePath = await privateDir(
            join(node.paths.spool, input.scope.checkpointId, dataset.datasetId, "bundle"),
          );
          await captureDatabaseBundle({
            pool: pgPool, directory: sourcePath, scope: input.scope, sealer,
            maxBytes: config.maxBundleBytes, signal: input.signal,
          });
        }
        if (!sourcePath || !isAbsolute(sourcePath)) conflict();
        const source = await inspectManagedRoot(sourcePath);
        await collectSourceInventory(source, spool, INVENTORY_LIMITS, input.signal);
        const summary = await consumeSourceInventory({
          spool, scope: { ...input.scope, datasetId: dataset.datasetId },
          signal: input.signal, maxSpoolBytes: dataset.maxSpoolBytes,
        });
        summaries.push({ datasetId: dataset.datasetId, summary });
      }
    } finally {
      sealer.destroy();
    }
    const databaseDataset = input.datasets.find(d => d.kind === "database-checkpoint");
    if (!databaseDataset) conflict();
    const set = assembleCheckpointSet({
      scope: input.scope, homeioDatabaseDatasetId: databaseDataset.datasetId,
      expectedDatasets: input.datasets.map(({ datasetId, kind, consistency }) =>
        ({ datasetId, kind, consistency })),
      manifests: summaries.map(({ datasetId, summary }) =>
        ({ scope: { ...input.scope, datasetId }, summary })),
    });
    const receipt = await createCheckpointReceipt(context, set, config.planDigest);
    return { set, receipt, summaries };
  };
}

/** Source serve: open one single-dataset listener per dataset on consecutive
 * ports from the local control listener base, then offer the checkpoint over the
 * control plane; the target fetches and commits before responding. */
export function serveCheckpointAdapter(node: HaNode, config: HaAdapterConfig, datasets: HaDatasetPlan[]) {
  return async (input: {
    scope: CheckpointScope; receipt: CheckpointReceipt;
    summaries: Array<{ datasetId: string; summary: ManifestSummary }>;
    signal: AbortSignal;
  }) => {
    const context = operationalContext(node);
    const budget = new ReplicationBudget(config.rateBytesPerSecond);
    const listeners: Array<{ close: () => Promise<void> }> = [];
    try {
      const offers: Array<{ offer: DatasetOffer; endpoint: PrivateEndpoint }> = [];
      for (const [index, { datasetId, summary }] of input.summaries.entries()) {
        const plan = datasets.find(d => d.datasetId === datasetId);
        if (!plan) conflict();
        const rootPath = plan.kind === "database-checkpoint"
          ? join(node.paths.spool, input.scope.checkpointId, datasetId, "bundle")
          : config.sourceRoots[datasetId];
        if (!rootPath) conflict();
        const endpoint = localDatasetEndpoint(config.localHost, config.peerEndpoint.port, index);
        const offer: DatasetOffer = {
          scope: { ...input.scope, datasetId }, summary, maxSpoolBytes: plan.maxSpoolBytes,
        };
        listeners.push(await startReplicaDatasetListener({
          ...context, endpoint, root: await inspectManagedRoot(rootPath),
          spool: await inspectManagedRoot(
            join(node.paths.spool, input.scope.checkpointId, datasetId, "spool"),
          ),
          offer, budget, signal: input.signal,
        }));
        offers.push({ offer, endpoint });
      }
      const result = await sendHaControlMessage({
        ...context, endpoint: config.peerEndpoint,
        targetNodeId: input.scope.targetNodeId, kind: "checkpoint-offer",
        payload: { receipt: input.receipt, offers }, signal: input.signal,
        deadlineMs: 12 * 60 * 60_000,
      }) as { setDigest?: unknown };
      if (result?.setDigest !== input.receipt.payload.set.digest) conflict();
    } finally {
      for (const listener of listeners) await listener.close().catch(() => undefined);
    }
  };
}

function withinRoot(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export function stackCompatibility(config: HaAdapterConfig): StackCompatibilityCheck {
  return async (stack) => {
    const stacksRoot = serverEnv.STORE_STACKS_ROOT;
    if (!isAbsolute(stack.composePath) || !withinRoot(stacksRoot, stack.composePath)) conflict();
    await access(stack.composePath);
    if (stack.appDataRoot !== null &&
        (!isAbsolute(stack.appDataRoot) || !withinRoot(serverEnv.STORE_APP_DATA_ROOT, stack.appDataRoot))) {
      conflict();
    }
    void config;
  };
}

export function photoCompatibility(config: HaAdapterConfig): PhotoCompatibilityCheck {
  return async (request) => {
    if (request.kind === "model") {
      const expected = config.photoEmbeddingDimensions?.[request.vector];
      if (!expected || expected !== request.dimensions) conflict();
      return;
    }
    if (!isAbsolute(request.path) || !withinRoot(serverEnv.FILES_ROOT, request.path)) conflict();
    if (!request.missing) await access(request.path);
  };
}

/** Check the full transfer against current free capacity before starting.
 * Later budget checks protect the safety reserve as bytes are consumed;
 * requiring the initial total every time would double-count staged bytes. */
export function receiveCapacityCheck(path: string, summary: ManifestSummary, spoolBytes: number,
  measure: (path: string) => Promise<Pick<Awaited<ReturnType<typeof measureTargetDirectory>>,
    "totalBytes" | "availableBytes" | "availableInodes" | "localPersistent">> =
      path => measureTargetDirectory(path, { writeProbe: false })) {
  let initial = true;
  return async (signal: AbortSignal) => {
    signal.throwIfAborted();
    const measured = await measure(path);
    const fraction = BigInt(measured.totalBytes) / 20n;
    const reserve = fraction > 1073741824n ? fraction : 1073741824n;
    const required = reserve + (initial
      ? BigInt(summary.bytes) + BigInt(summary.largestFile) + BigInt(spoolBytes)
      : 32n * 1024n * 1024n);
    const inodes = initial ? BigInt(summary.entries) + 16n : 16n;
    if (!measured.localPersistent || BigInt(measured.availableBytes) < required ||
        measured.availableInodes === null || BigInt(measured.availableInodes) < inodes) conflict();
    initial = false;
  };
}

/** Target receive: verify receipt, journal begin, fetch every dataset,
 * materialize + stage-restore the DB bundle, evidence, verify + commit. */
export function receiveCheckpointAdapter(node: HaNode, config: HaAdapterConfig, datasets: HaDatasetPlan[]) {
  return async (input: {
    receipt: CheckpointReceipt;
    offers: Array<{ offer: DatasetOffer; endpoint: PrivateEndpoint }>;
    signal: AbortSignal;
  }) => {
    const context = operationalContext(node);
    const state = await node.stateStore.load();
    if (!state.membership) conflict();
    const journal = new ReplicaCheckpointJournal(node.paths.journal, {
      clusterId: state.membership.clusterId, targetNodeId: state.nodeId,
    });
    let ledger = await journal.load().catch(async (error) => {
      if ((error as ClusterStateError).code === "missing") return journal.initialize();
      throw error;
    });
    const previousDigest = ledger.committed?.set.digest ?? null;
    const { set, sourceReceiptDigest } = await verifyCheckpointReceipt(
      context, input.receipt,
      { planDigest: config.planDigest, previousCheckpointDigest: previousDigest },
    );
    if (!Array.isArray(input.offers) || input.offers.length !== datasets.length) conflict();
    verifyCheckpointOffers(set, datasets, input.offers.map(({ offer }) => offer));
    for (const { endpoint } of input.offers) parsePrivateEndpoint(endpoint);
    ledger = await journal.begin(ledger.revision, {
      set, sourceReceiptDigest, layoutDigest: config.layoutDigest,
    });
    const budget = new ReplicationBudget(config.rateBytesPerSecond);
    const summaries: Array<{ datasetId: string; summary: ManifestSummary }> = [];
    const staging = new Map<string, Awaited<ReturnType<typeof createCheckpointStaging>>>();
    try {
      for (const { offer, endpoint } of input.offers) {
        const stagingParent = config.stagingRoots[offer.scope.datasetId];
        if (!stagingParent) conflict();
        const directory = await createCheckpointStaging(stagingParent, set.scope.checkpointId);
        staging.set(offer.scope.datasetId, directory);
        const summary = await fetchReplicaDataset({
          ...context, endpoint, directory,
          offer, budget, receipt: input.receipt,
          expected: {
            planDigest: config.planDigest, previousCheckpointDigest: previousDigest,
            resumeReceiptDigest: sourceReceiptDigest,
          },
          checkCapacity: receiveCapacityCheck(directory.path, offer.summary, offer.maxSpoolBytes), signal: input.signal,
        });
        if (JSON.stringify(summary) !== JSON.stringify(offer.summary)) conflict();
        summaries.push({ datasetId: offer.scope.datasetId, summary });
      }
      verifyCheckpointOffers(set, datasets, input.offers.map(({ offer }, index) => ({
        ...offer, summary: summaries[index].summary,
      })));
      // Materialize + restore the database dataset into isolated staging.
      const databasePlan = datasets.find(d => d.kind === "database-checkpoint");
      if (!databasePlan) conflict();
      const dbOffer = input.offers.find(o => o.offer.scope.datasetId === databasePlan.datasetId);
      if (!dbOffer) conflict();
      const materializedPath = await privateDir(
        join(node.paths.spool, set.scope.checkpointId, "db-materialized"),
      );
      const dbStagingRoot = staging.get(databasePlan.datasetId);
      if (!dbStagingRoot) conflict();
      const materializedRoot = await inspectManagedRoot(materializedPath);
      await budget.run(input.signal, receiveCapacityCheck(materializedPath, dbOffer.offer.summary, databasePlan.maxSpoolBytes), gate =>
        materializeDataset({
          staging: dbStagingRoot,
          destination: materializedRoot,
          scope: dbOffer.offer.scope, expectedSummary: dbOffer.offer.summary,
          maxSpoolBytes: databasePlan.maxSpoolBytes, gate, signal: input.signal,
          ownership: "current-user",
        }));
      const bundle = await readDatabaseBundleManifest(materializedPath);
      if (JSON.stringify(bundle.scope) !== JSON.stringify(set.scope)) conflict();
      const opener = await durableRecipientOpener(context, node.paths.recipient, set.scope, bundle.header);
      let stage: Awaited<ReturnType<typeof provisionStageDatabase>>;
      try {
        stage = await provisionStageDatabase({
          localConnectionString: serverEnv.DATABASE_URL, privateRoot: node.paths.stage,
          scope: set.scope, catalogDigest: bundle.catalogDigest, signal: input.signal,
        });
      } catch {
        stage = await reopenStageDatabase({
          localConnectionString: serverEnv.DATABASE_URL, privateRoot: node.paths.stage,
          scope: set.scope, catalogDigest: bundle.catalogDigest,
        });
      }
      let restored: Awaited<ReturnType<typeof restoreDatabaseBundle>>;
      try {
        restored = await restoreDatabaseBundle({
          pool: stage.pool, directory: materializedPath, scope: set.scope,
          localNonce: stage.nonce, expectedManifestDigest: bundle.manifestDigest,
          opener, maxBytes: config.maxBundleBytes, signal: input.signal,
          verifyPhotoCompatibility: photoCompatibility(config),
          verifyStackCompatibility: stackCompatibility(config),
        });
      } finally {
        opener.destroy();
        await stage.pool.end().catch(() => undefined);
      }
      const evidence = {
        databaseValidationDigest: databaseValidationDigest({
          scope: set.scope, catalogDigest: restored.catalogDigest,
          bundleManifestDigest: restored.manifestDigest,
          ingressDigest: createHash("sha256").update(JSON.stringify(restored.ingress)).digest("hex"),
          integrationsDigest: createHash("sha256").update(JSON.stringify(restored.integrations)).digest("hex"),
        }),
        stagingSealDigest: stagingSealDigest({
          scope: set.scope, layoutDigest: config.layoutDigest, summaries,
        }),
      };
      ledger = await journal.recordVerified(ledger.revision, {
        set, sourceReceiptDigest, layoutDigest: config.layoutDigest, ...evidence,
      });
      const pending = ledger.pending;
      if (!pending || pending.stage !== "verified") conflict();
      ledger = await journal.commit(ledger.revision, set.digest, pending.proof.digest);
      return { setDigest: set.digest, ...evidence };
    } catch (error) {
      // Leave pending journal + staged bytes for explicit recovery; never
      // auto-discard evidence of a failed checkpoint.
      throw error;
    }
  };
}

/** Workload quiesce/resume/activate via the app lifecycle chokepoint.
 * Stop is always permitted by the role guard; start requires writer role,
 * which the promoted node has by the time activation runs. */
export type QuiescedWorkloads = { appIds: string[]; tunnelRunning: boolean };

export async function waitForWorkloadOperation(
  operationId: string, signal: AbortSignal,
  readStatus: (id: string) => Promise<{ status: string } | null>,
  pollMs = 250,
): Promise<void> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(15 * 60_000)]);
  for (;;) {
    deadline.throwIfAborted();
    const operation = await readStatus(operationId);
    if (!operation || operation.status === "error") conflict();
    if (operation.status === "success") return;
    await delay(pollMs, undefined, { signal: deadline });
  }
}

export async function quiesceWorkloads(
  snapshot: QuiescedWorkloads, signal: AbortSignal,
): Promise<void> {
  const [{ listInstalledApps }, { startAppLifecycleAction }, { getStoreOperation },
    { deactivateCloudflareTunnel, getCloudflareTunnelStatus }] =
    await Promise.all([
      import("@/lib/server/modules/apps/service"),
      import("@/lib/server/modules/store/service"),
      import("@/lib/server/modules/apps/operations"),
      import("@/lib/server/modules/integrations/cloudflare-tunnel-service"),
    ]);
  const apps = await listInstalledApps({ bypassCache: true });
  // Unknown/transitioning or paused applications cannot be safely copied.
  if (apps.some(app => app.activeOperation || app.status === "unknown" || app.status === "paused")) conflict();
  const ingress = await getCloudflareTunnelStatus();
  if (ingress.error || ingress.otherConnectors.some(connector => connector.running && connector.sameTunnel !== false)) conflict();
  snapshot.appIds = apps.filter(app => app.status === "running" || app.status === "partial").map(app => app.id);
  snapshot.tunnelRunning = ingress.running;
  if (ingress.installed) {
    const stopped = await deactivateCloudflareTunnel();
    if (stopped.running || stopped.error) conflict();
  }
  for (const appId of snapshot.appIds) {
    signal.throwIfAborted();
    const { operationId } = await startAppLifecycleAction({ appId, action: "stop" });
    await waitForWorkloadOperation(operationId, signal, getStoreOperation);
  }
  const remaining = await listInstalledApps({ bypassCache: true });
  if (remaining.some(app => app.status !== "stopped" || app.activeOperation)) conflict();
}

export async function startWorkloads(snapshot: QuiescedWorkloads, signal: AbortSignal): Promise<void> {
  const [{ startAppLifecycleAction }, { getStoreOperation }, { listInstalledApps }] = await Promise.all([
    import("@/lib/server/modules/store/service"),
    import("@/lib/server/modules/apps/operations"),
    import("@/lib/server/modules/apps/service"),
  ]);
  const apps = await listInstalledApps({ bypassCache: true });
  for (const appId of snapshot.appIds) {
    signal.throwIfAborted();
    const app = apps.find(item => item.id === appId);
    if (!app || app.activeOperation || app.status === "unknown") conflict();
    if (app.status === "running") continue;
    const { operationId } = await startAppLifecycleAction({ appId, action: "start" });
    await waitForWorkloadOperation(operationId, signal, getStoreOperation);
  }
  if (snapshot.tunnelRunning) {
    const [{ getCloudflareTunnelConfig }, { activateCloudflareTunnel, getCloudflareTunnelStatus }] =
      await Promise.all([
        import("@/lib/server/modules/integrations/cloudflare-tunnel-config"),
        import("@/lib/server/modules/integrations/cloudflare-tunnel-service"),
      ]);
    if (!(await getCloudflareTunnelStatus()).running) {
      const config = await getCloudflareTunnelConfig();
      if (!config.token) conflict();
      const status = await activateCloudflareTunnel(config.token);
      if (!status.running || status.error) conflict();
    }
  }
}
