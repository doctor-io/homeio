import "server-only";

import { setTimeout as delay } from "node:timers/promises";
import { createHash } from "node:crypto";
import { access, mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { serverEnv } from "@/lib/server/env";
import { pgPool } from "@/lib/server/db/postgres";
import { createCheckpointStaging } from "./checkpoint-staging";
import { verifyCheckpointOffers } from "./checkpoint-offers";
import { assembleCheckpointSet } from "./checkpoint-set";
import { ReplicaCheckpointJournal } from "./checkpoint-journal";
import { createCheckpointReceipt, verifyCheckpointReceipt, type CheckpointReceipt } from "./checkpoint-receipt";
import { databaseValidationDigest, stagingSealDigest, type HaDatasetPlan, type HaProgress } from "./coordinator";
import { datasetLabel, updateCopyProgress } from "./progress";
import { sendHaControlMessage } from "./control-transport";
import {
  captureDatabaseBundle, readDatabaseBundleManifest, restoreDatabaseBundle,
} from "./database-bundle";
import type { DatasetOffer, DatasetTransferStats } from "./dataset-stream";
import { materializeDataset } from "./materialize";
import {
  clearFreshDatasetTree, datasetPublishPaths, publishMaterializedDataset,
} from "./publish-dataset";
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
import {
  assertLocalPrivateEndpoint, localDatasetEndpoint, parsePrivateEndpoint,
  type PrivateEndpoint,
} from "./private-endpoint";
import { HaConfigStore, loadReconciledHaConfig } from "./config";
import {
  resolveStoreAppDataRoot, resolveStoreStacksRoot,
} from "@/lib/server/storage/data-root";
import {
  collectExternalDependencies, externalDependencyBlockers,
  HaExternalDependencyError,
} from "./preflight-collector";
import {
  fenceProtectedWorkloads, haSharedWritesAllowed, noteWorkloadFenceHeld,
  refreshHaRuntime, restoreProtectedWorkloadRestartPolicies,
} from "./runtime";

/**
 * Runtime adapters binding the coordinator ports to the existing HA
 * primitives. All roots/endpoints come from local admin configuration,
 * never from a peer. Dataset roots must be disjoint and locally approved
 * (preflight plan); overlapping roots fail closed in layout binding.
 */
export type HaAdapterConfig = {
  peerEndpoint: PrivateEndpoint;
  /** This node's bind endpoint for dataset listeners (offers point here).
   * Dataset listeners bind localEndpoint.host, never the peer's address. */
  localEndpoint: PrivateEndpoint;
  /** Listen host from local env (enrollment hardening); fallback bind host
   * only for callers that supply no localEndpoint. */
  localHost?: string | undefined;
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

function conflict(reason?: string, detail?: string): never {
  throw new ClusterStateError("conflict", reason, detail);
}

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
    onProgress?: (progress: HaProgress) => void;
  }) => {
    const startedAtMs = Date.now();
    const context = operationalContext(node);
    const keyOffer = await sendHaControlMessage({
      ...context, endpoint: config.peerEndpoint, targetNodeId: input.scope.targetNodeId,
      kind: "recipient-offer", payload: input.scope, signal: input.signal,
    });
    const sealer = await createSecretSealer(context, keyOffer, input.scope);
    const summaries: Array<{ datasetId: string; summary: ManifestSummary }> = [];
    try {
      for (const dataset of input.datasets) {
        // Preparing: total is honestly unknown until every folder is
        // inventoried; report the current folder and counts so far.
        input.onProgress?.({
          phase: "capture", datasetId: dataset.datasetId,
          bytesTransferred: summaries.reduce((n, x) => n + x.summary.bytes, 0),
          bytesTotal: 0,
          filesTransferred: summaries.reduce((n, x) => n + x.summary.files, 0),
          startedAtMs,
        });
        updateCopyProgress({
          stage: "preparing", currentLabel: datasetLabel(dataset.datasetId),
          bytesTotal: null, filesTotal: null,
          filesTransferred: summaries.reduce((n, x) => n + x.summary.files, 0),
        });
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
        if (!sourcePath || !isAbsolute(sourcePath)) {
          conflict("source-root-missing", `dataset=${dataset.datasetId}`);
        }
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
    if (!databaseDataset) conflict("dataset-offers-mismatch", "no database dataset in the copy plan");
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
    onProgress?: (progress: HaProgress) => void;
  }) => {
    const startedAtMs = Date.now();
    const bytesTotal = input.summaries.reduce((n, x) => n + x.summary.bytes, 0);
    const filesTotal = input.summaries.reduce((n, x) => n + x.summary.files, 0);
    const context = operationalContext(node);
    const budget = new ReplicationBudget(config.rateBytesPerSecond);
    const listeners: Array<{
      close: () => Promise<void>; stats: () => DatasetTransferStats | null;
    }> = [];
    try {
      const offers: Array<{ offer: DatasetOffer; endpoint: PrivateEndpoint }> = [];
      for (const [index, { datasetId, summary }] of input.summaries.entries()) {
        const plan = datasets.find(d => d.datasetId === datasetId);
        if (!plan) conflict("dataset-offers-mismatch", `dataset=${datasetId} not in the saved copy plan`);
        const rootPath = plan.kind === "database-checkpoint"
          ? join(node.paths.spool, input.scope.checkpointId, datasetId, "bundle")
          : config.sourceRoots[datasetId];
        if (!rootPath) conflict("source-root-missing", `dataset=${datasetId}`);
        // Bind THIS node's address (never the peer's host, which fails on
        // two real machines), validated as a locally owned private
        // interface. Callers without a localEndpoint fall back to deriving
        // the dataset endpoint from the local listen host + peer port.
        const endpoint = config.localEndpoint
          ? assertLocalPrivateEndpoint({
              host: config.localEndpoint.host,
              port: config.localEndpoint.port + 1 + index,
            })
          : localDatasetEndpoint(config.localHost, config.peerEndpoint.port, index);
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
      // Live counters: poll each dataset listener's real transfer stats
      // while the backup computer fetches and checks. Reused unchanged
      // files count as copied (they are already verified there), which
      // is what the percent must reflect.
      const emitProgress = () => {
        let bytes = 0, files = 0, currentDataset: string | undefined;
        listeners.forEach((listener, index) => {
          const stats = listener.stats();
          if (!stats) return;
          bytes += stats.transferredBytes + stats.reusedBytes;
          files += stats.transferredFiles + stats.reusedFiles;
          if (stats.transferredFiles + stats.reusedFiles <
              input.summaries[index].summary.files) {
            currentDataset ??= input.summaries[index].datasetId;
          }
        });
        // A dataset the backup has not started fetching yet is still
        // "copying", not "checking".
        if (!currentDataset && bytes < bytesTotal) {
          currentDataset = input.summaries.find((summary, index) => {
            const stats = listeners[index].stats();
            return !stats || stats.transferredFiles + stats.reusedFiles < summary.summary.files;
          })?.datasetId;
        }
        input.onProgress?.({
          phase: "transfer", datasetId: currentDataset,
          bytesTransferred: bytes, bytesTotal,
          filesTransferred: files, filesTotal, startedAtMs,
        });
        updateCopyProgress({
          stage: bytes >= bytesTotal && bytesTotal > 0 ? "checking" : "copying",
          bytesTransferred: bytes, bytesTotal,
          filesTransferred: files, filesTotal,
          currentLabel: datasetLabel(currentDataset) ??
            "backup computer checking the copy",
        });
      };
      emitProgress();
      const progressTimer = setInterval(emitProgress, 500);
      progressTimer.unref?.();
      let result: { setDigest?: unknown };
      try {
        result = await sendHaControlMessage({
          ...context, endpoint: config.peerEndpoint,
          targetNodeId: input.scope.targetNodeId, kind: "checkpoint-offer",
          payload: { receipt: input.receipt, offers }, signal: input.signal,
          deadlineMs: 12 * 60 * 60_000,
        }) as { setDigest?: unknown };
      } finally {
        clearInterval(progressTimer);
        emitProgress();
      }
      if (result?.setDigest !== input.receipt.payload.set.digest) {
        conflict("checkpoint-set-digest-mismatch", "the backup computer committed a different copy than the one sent");
      }
      // Transfer economics for the coordinator/audit: unchanged bytes the
      // target reused from its previous verified checkpoint never crossed
      // the network (null stats = dataset not fetched incrementally).
      const totals: DatasetTransferStats = {
        reusedFiles: 0, reusedBytes: 0, transferredFiles: 0, transferredBytes: 0,
      };
      for (const listener of listeners) {
        const stats = listener.stats();
        if (!stats) continue;
        totals.reusedFiles += stats.reusedFiles;
        totals.reusedBytes += stats.reusedBytes;
        totals.transferredFiles += stats.transferredFiles;
        totals.transferredBytes += stats.transferredBytes;
      }
      return totals;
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
    void config;
    // Copied app folders are still in staging until switching publishes
    // them, so checking the live folders here would fail every first
    // copy with an app. Map the app onto this computer's own folders by
    // its folder name; activation verifies the published compose file
    // before starting anything.
    if (stack.composePath === "") return { composePath: "", appDataRoot: stack.appDataRoot };
    if (!isAbsolute(stack.composePath)) {
      conflict("plan-digest-mismatch", "an app compose file in the copy has no usable folder");
    }
    const composeDir = basename(dirname(stack.composePath));
    const composeFile = basename(stack.composePath);
    if (!composeDir || !composeFile) {
      conflict("plan-digest-mismatch", "an app compose file in the copy has no usable folder");
    }
    return {
      composePath: join(resolveStoreStacksRoot(), composeDir, composeFile),
      appDataRoot: stack.appDataRoot === null ? null
        : join(resolveStoreAppDataRoot(), basename(stack.appDataRoot)),
    };
  };
}

export function photoCompatibility(config: HaAdapterConfig): PhotoCompatibilityCheck {
  return async (request) => {
    if (request.kind === "model") {
      const expected = config.photoEmbeddingDimensions?.[request.vector];
      if (!expected || expected !== request.dimensions) conflict("photo-compatibility", "photo search model size differs on this computer");
      return;
    }
    // Photo paths are relative to the files folder; copied files are in
    // staging until switching, so only the logical path is checked here.
    if (isAbsolute(request.path)) conflict("photo-compatibility", "a photo folder in the copy has no usable folder");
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
        (measured.availableInodes !== null && BigInt(measured.availableInodes) < inodes)) {
      conflict("receive-capacity",
        `availableBytes=${measured.availableBytes} requiredBytes=${required.toString()} ` +
        `localPersistent=${measured.localPersistent}`);
    }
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
    if (!state.membership) conflict("peer-not-member", `role=${state.role}`);
    const journal = new ReplicaCheckpointJournal(node.paths.journal, {
      clusterId: state.membership.clusterId, targetNodeId: state.nodeId,
    });
    let ledger = await journal.load().catch(async (error) => {
      if ((error as ClusterStateError).code === "missing") return journal.initialize();
      throw error;
    });
    const previousDigest = ledger.committed?.set.digest ?? null;
    // Incremental reuse source: the journal-committed previous checkpoint's
    // staging (never a pending/failed attempt). Its absence when a previous
    // checkpoint is committed fails closed in fetch/receive.
    const previousCheckpointId = ledger.committed?.set.scope.checkpointId ?? null;
    const { set, sourceReceiptDigest } = await verifyCheckpointReceipt(
      context, input.receipt,
      { planDigest: config.planDigest, previousCheckpointDigest: previousDigest },
    );
    if (!Array.isArray(input.offers) || input.offers.length !== datasets.length) {
      conflict("dataset-offers-mismatch",
        `offers=${Array.isArray(input.offers) ? input.offers.length : "invalid"} savedDatasets=${datasets.length}`);
    }
    verifyCheckpointOffers(set, datasets, input.offers.map(({ offer }) => offer));
    for (const { endpoint } of input.offers) parsePrivateEndpoint(endpoint);
    ledger = await journal.begin(ledger.revision, {
      set, sourceReceiptDigest, layoutDigest: config.layoutDigest,
    });
    const budget = new ReplicationBudget(config.rateBytesPerSecond);
    const receiveBytesTotal = input.offers.reduce(
      (n, o) => n + o.offer.summary.bytes, 0);
    const receiveFilesTotal = input.offers.reduce(
      (n, o) => n + o.offer.summary.files, 0);
    updateCopyProgress({
      stage: "copying", bytesTransferred: 0, bytesTotal: receiveBytesTotal,
      filesTransferred: 0, filesTotal: receiveFilesTotal,
      currentLabel: datasetLabel(input.offers[0]?.offer.scope.datasetId),
    });
    const summaries: Array<{ datasetId: string; summary: ManifestSummary }> = [];
    const staging = new Map<string, Awaited<ReturnType<typeof createCheckpointStaging>>>();
    const totals: DatasetTransferStats = {
      reusedFiles: 0, reusedBytes: 0, transferredFiles: 0, transferredBytes: 0,
    };
    try {
      for (const { offer, endpoint } of input.offers) {
        const stagingParent = config.stagingRoots[offer.scope.datasetId];
        if (!stagingParent) conflict("staging-root-missing", `dataset=${offer.scope.datasetId}`);
        const directory = await createCheckpointStaging(stagingParent, set.scope.checkpointId);
        staging.set(offer.scope.datasetId, directory);
        const summary = await fetchReplicaDataset({
          ...context, endpoint, directory,
          offer, budget, receipt: input.receipt,
          expected: {
            planDigest: config.planDigest, previousCheckpointDigest: previousDigest,
            resumeReceiptDigest: sourceReceiptDigest,
          },
          ...(previousCheckpointId ? {
            previousDirectory: await inspectManagedRoot(
              join(stagingParent, previousCheckpointId)),
          } : {}),
          onStats: stats => {
            updateCopyProgress({
              stage: "copying",
              bytesTransferred: totals.transferredBytes + totals.reusedBytes +
                stats.transferredBytes + stats.reusedBytes,
              bytesTotal: receiveBytesTotal,
              filesTransferred: totals.transferredFiles + totals.reusedFiles +
                stats.transferredFiles + stats.reusedFiles,
              filesTotal: receiveFilesTotal,
              currentLabel: datasetLabel(offer.scope.datasetId),
            });
          },
          checkCapacity: receiveCapacityCheck(directory.path, offer.summary, offer.maxSpoolBytes), signal: input.signal,
        });
        if (JSON.stringify(summary) !== JSON.stringify(offer.summary)) {
          conflict("dataset-summary-mismatch", `dataset=${offer.scope.datasetId}`);
        }
        totals.transferredBytes += offer.summary.bytes;
        totals.transferredFiles += offer.summary.files;
        updateCopyProgress({
          stage: "copying", bytesTransferred: totals.transferredBytes,
          bytesTotal: receiveBytesTotal,
          filesTransferred: totals.transferredFiles,
          filesTotal: receiveFilesTotal,
          currentLabel: datasetLabel(offer.scope.datasetId),
        });
        summaries.push({ datasetId: offer.scope.datasetId, summary });
      }
      verifyCheckpointOffers(set, datasets, input.offers.map(({ offer }, index) => ({
        ...offer, summary: summaries[index].summary,
      })));
      updateCopyProgress({
        stage: "checking", currentLabel: "checking the copied database and folders",
        bytesTransferred: receiveBytesTotal, bytesTotal: receiveBytesTotal,
        filesTransferred: receiveFilesTotal, filesTotal: receiveFilesTotal,
      });
      // Materialize + restore the database dataset into isolated staging.
      const databasePlan = datasets.find(d => d.kind === "database-checkpoint");
      if (!databasePlan) conflict("dataset-offers-mismatch", "no database dataset in the saved copy plan");
      const dbOffer = input.offers.find(o => o.offer.scope.datasetId === databasePlan.datasetId);
      if (!dbOffer) conflict("dataset-offers-mismatch", `dataset=${databasePlan.datasetId} was not offered`);
      const materializedPath = await privateDir(
        join(node.paths.spool, set.scope.checkpointId, "db-materialized"),
      );
      const dbStagingRoot = staging.get(databasePlan.datasetId);
      if (!dbStagingRoot) conflict("staging-root-missing", `dataset=${databasePlan.datasetId}`);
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
      if (JSON.stringify(bundle.scope) !== JSON.stringify(set.scope)) {
        conflict("checkpoint-receipt-mismatch", "the database copy belongs to a different checkpoint");
      }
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
      const metaDir = await privateDir(join(node.paths.spool, set.scope.checkpointId));
      await writeFile(join(metaDir, "activation.json"), JSON.stringify({
        scope: set.scope, summaries, ingress: restored.ingress,
      }), { mode: 0o600 });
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
      if (!pending || pending.stage !== "verified") {
        conflict("recipient-checkpoint-pending", `stage=${pending?.stage ?? "none"}`);
      }
      ledger = await journal.commit(ledger.revision, set.digest, pending.proof.digest);
      return { setDigest: set.digest, ...evidence, transfer: totals };
    } catch (error) {
      console.error("[ha] checkpoint receive failed:", error instanceof Error ? error.stack : error);
      // Leave pending journal + staged bytes for explicit recovery; never
      // auto-discard evidence of a failed checkpoint.
      throw error;
    }
  };
}

/** Workload quiesce/resume/activate via the app lifecycle chokepoint.
 * Stop is always permitted by the role guard; start requires writer role,
 * which the promoted node has by the time activation runs.
 *
 * Lifecycle actions are QUEUED asynchronously by startStoreOperation, so
 * quiesce/start must wait for each operation to reach a terminal state and
 * verify the resulting app status — returning after queueing would copy
 * data while apps are still writing. Any timeout/error fails closed.
 * Unknown/paused/transitioning apps and a tunnel with other running
 * connectors also fail closed, and the snapshot is populated before
 * anything stops so an abort can resume exactly what was quiesced.
 * Both snapshot shapes are kept in sync ({stoppedApps, tunnelWasActive}
 * and {appIds, tunnelRunning}) so either caller can drive resume. */
export type QuiescedWorkloads = {
  stoppedApps?: string[]; tunnelWasActive?: boolean;
  appIds?: string[]; tunnelRunning?: boolean;
  /** Docker restart policies were disabled (fenced) for every installed
   * app, so a daemon/host reboot cannot resurrect them mid-capture or
   * after role loss. Resume restores the recorded originals. */
  restartPoliciesFenced?: boolean;
};
type QuiescedSnapshot = Required<QuiescedWorkloads>;

/** Block sync/switchover before anything stops when app data lives
 * outside the replicated roots. Roots come from the saved local HA
 * config; without one the scan cannot prove coverage and fails closed. */
async function assertNoExternalDependencyBlockers(): Promise<void> {
  const stateDir = serverEnv.HOMEIO_HA_STATE_DIR;
  if (!stateDir || !isAbsolute(stateDir)) conflict("external-dependency-config-missing", "HA state folder is not set");
  // Upgrade a pre-app-folders saved setup first, so an app compose file
  // in the stacks folder is inside the copied folders, not a blocker.
  const config = await loadReconciledHaConfig(
    new HaConfigStore(join(stateDir, "config")),
    {
      filesRoot: resolve(serverEnv.FILES_ROOT),
      stacksRoot: resolveStoreStacksRoot(),
      appDataRoot: resolveStoreAppDataRoot(),
    },
  );
  if (!config) conflict("external-dependency-config-missing", "no saved copy setup on this computer");
  const blockers = externalDependencyBlockers(
    await collectExternalDependencies(config));
  if (blockers.length) throw new HaExternalDependencyError(blockers);
}

export async function waitForStoreOperation(
  operationId: string,
  getOperation: (id: string) => Promise<{ status: string } | null>,
  options: { timeoutMs?: number; pollMs?: number } = {},
): Promise<void> {
  const deadline = Date.now() + (options.timeoutMs ?? 10 * 60_000);
  for (;;) {
    const operation = await getOperation(operationId);
    if (!operation) conflict("app-operation-missing");
    if (operation.status === "success") return;
    if (operation.status === "error") conflict("app-operation-failed");
    if (Date.now() >= deadline) conflict("app-operation-timeout");
    await new Promise(resolve => setTimeout(resolve, options.pollMs ?? 500));
  }
}

export async function waitForWorkloadOperation(
  operationId: string, signal: AbortSignal,
  readStatus: (id: string) => Promise<{ status: string } | null>,
  pollMs = 250,
): Promise<void> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(15 * 60_000)]);
  for (;;) {
    deadline.throwIfAborted();
    const operation = await readStatus(operationId);
    if (!operation) conflict("app-operation-missing");
    if (operation.status === "error") conflict("app-operation-failed");
    if (operation.status === "success") return;
    await delay(pollMs, undefined, { signal: deadline });
  }
}

async function lifecycleAndWait(
  appId: string, action: "stop" | "start", signal?: AbortSignal,
): Promise<void> {
  const [{ startAppLifecycleAction }, { getStoreOperation }] = await Promise.all([
    import("@/lib/server/modules/store/service"),
    import("@/lib/server/modules/apps/operations"),
  ]);
  const { operationId } = await startAppLifecycleAction({ appId, action });
  if (signal) await waitForWorkloadOperation(operationId, signal, getStoreOperation);
  else await waitForStoreOperation(operationId, getStoreOperation);
}

export function quiesceWorkloads(): Promise<QuiescedSnapshot>;
export function quiesceWorkloads(
  snapshot: QuiescedWorkloads, signal: AbortSignal,
): Promise<void>;
export async function quiesceWorkloads(
  snapshot?: QuiescedWorkloads, signal?: AbortSignal,
): Promise<QuiescedSnapshot | void> {
  const [{ listInstalledApps },
    { deactivateCloudflareTunnel, getCloudflareTunnelStatus }] =
    await Promise.all([
      import("@/lib/server/modules/apps/service"),
      import("@/lib/server/modules/integrations/cloudflare-tunnel-service"),
    ]);
  // External binds/DBs first: a blocked sync stops nothing.
  await assertNoExternalDependencyBlockers();
  const apps = await listInstalledApps({ bypassCache: true });
  // Unknown/transitioning or paused applications cannot be safely copied.
  const unsettled = apps.filter(app => app.activeOperation || app.status === "unknown" || app.status === "paused");
  if (unsettled.length) {
    conflict("app-state-unknown",
      unsettled.map(app => `${app.id}=${app.activeOperation ? "changing" : app.status}`).join(", "));
  }
  const ingress = await getCloudflareTunnelStatus();
  if (ingress.otherConnectors.some(connector => connector.running && connector.sameTunnel !== false)) {
    conflict("tunnel-other-connectors");
  }
  if (ingress.error) {
    // Docker unreachable: fail closed only when a tunnel is actually
    // configured (it might be running unfenced). With no tunnel config
    // there is no ingress to fence.
    const { getCloudflareTunnelConfig } = await import(
      "@/lib/server/modules/integrations/cloudflare-tunnel-config");
    const tunnelConfig = await getCloudflareTunnelConfig().catch(() => null);
    if (!tunnelConfig || tunnelConfig.enabled || tunnelConfig.token) conflict("tunnel-state-unknown");
  }
  // Record the snapshot before stopping anything, so a pre-isolation abort
  // can resume the apps and restore the tunnel exactly as found.
  const stoppedApps = apps
    .filter(app => app.status === "running" || app.status === "partial")
    .map(app => app.id);
  const target: QuiescedWorkloads = snapshot ?? {};
  target.stoppedApps = stoppedApps;
  target.appIds = [...stoppedApps];
  target.tunnelWasActive = ingress.running;
  target.tunnelRunning = ingress.running;
  if (ingress.installed) {
    const stopped = await deactivateCloudflareTunnel();
    if (stopped.running || stopped.error) conflict("tunnel-stop-failed", stopped.error ?? undefined);
  }
  for (const appId of stoppedApps) {
    signal?.throwIfAborted();
    await lifecycleAndWait(appId, "stop", signal);
  }
  // Verify, don't trust the queue: nothing may still be running at capture.
  const remaining = await listInstalledApps({ bypassCache: true });
  const stillRunning = remaining.filter(app => app.status !== "stopped" || app.activeOperation);
  if (stillRunning.length) {
    conflict("app-not-stopped",
      stillRunning.map(app => `${app.id}=${app.activeOperation ? "changing" : app.status}`).join(", "));
  }
  // Fence Docker restart policies for EVERY installed app (running or
  // already stopped): "always"/"unless-stopped" would resurrect them on
  // daemon/host reboot during capture or after this node loses the role.
  // Originals are recorded durably; resume/activation restores them.
  await fenceProtectedWorkloads({
    projects: apps.map(app => app.stackName),
    names: apps.map(app => app.containerName).filter(
      (name): name is string => Boolean(name)),
  });
  target.restartPoliciesFenced = true;
  noteWorkloadFenceHeld(true);
  return snapshot ? undefined : target as QuiescedSnapshot;
}

export function startWorkloads(appIds: string[], signal?: AbortSignal): Promise<void>;
export function startWorkloads(
  snapshot: QuiescedWorkloads, signal: AbortSignal,
): Promise<void>;
export async function startWorkloads(
  input: string[] | QuiescedWorkloads, signal?: AbortSignal,
): Promise<void> {
  const appIds = Array.isArray(input) ? input : input.appIds ?? input.stoppedApps ?? [];
  const tunnelRunning = Array.isArray(input)
    ? false
    : input.tunnelRunning ?? input.tunnelWasActive ?? false;
  const { listInstalledApps } = await import("@/lib/server/modules/apps/service");
  const apps = await listInstalledApps({ bypassCache: true });
  let startedAny = false;
  for (const appId of appIds) {
    signal?.throwIfAborted();
    const app = apps.find(item => item.id === appId);
    if (!app || app.activeOperation || app.status === "unknown") {
      conflict("app-state-unknown", `${appId}=${!app ? "missing" : app.activeOperation ? "changing" : app.status}`);
    }
    if (app.status === "running") {
      // Already running proves nothing about role; only a verified writer
      // may restore policies without a lifecycle start asserting it.
      if (haSharedWritesAllowed()) startedAny = true;
      continue;
    }
    // Lifecycle start asserts the writer role; only after it succeeds may
    // recorded restart policies be restored (never on an unverified node).
    await lifecycleAndWait(appId, "start", signal);
    startedAny = true;
  }
  if (startedAny) await restoreProtectedWorkloadRestartPolicies();
  noteWorkloadFenceHeld(false);
  if (tunnelRunning) {
    const [{ getCloudflareTunnelConfig }, { activateCloudflareTunnel, getCloudflareTunnelStatus }] =
      await Promise.all([
        import("@/lib/server/modules/integrations/cloudflare-tunnel-config"),
        import("@/lib/server/modules/integrations/cloudflare-tunnel-service"),
      ]);
    if (!(await getCloudflareTunnelStatus()).running) {
      const config = await getCloudflareTunnelConfig();
      if (!config.token) conflict("tunnel-state-unknown", "the tunnel was running before copying but no tunnel token is saved");
      const status = await activateCloudflareTunnel(config.token);
      if (!status.running || status.error) conflict("tunnel-stop-failed", status.error ?? "the tunnel did not restart");
    }
  }
}

/**
 * Fenced activation on the promoted node, after durable promotion and with
 * the committed checkpoint journal as evidence: publish verified file
 * datasets into their live roots (old trees preserved aside), swap the
 * staged database into production (old DB preserved), activate ingress
 * from staged desired state, then start apps whose restart policy says
 * they should be running. Any failure leaves the node primary-not-serving;
 * preserved trees/DB allow manual recovery. Idempotent per checkpoint via
 * a private activation record: a second call for the same checkpoint is a
 * no-op success.
 */
export async function activateCheckpointAdapter(
  node: HaNode, config: HaAdapterConfig, datasets: HaDatasetPlan[],
  checkpointDigest: string, signal: AbortSignal,
): Promise<{ checkpointId: string; preservedDatabase: string }> {
  const state = await node.stateStore.load();
  if (state.role !== "primary" || !state.membership) conflict("activation-not-primary", `role=${state.role}`);
  const journal = new ReplicaCheckpointJournal(node.paths.journal, {
    clusterId: state.membership.clusterId, targetNodeId: state.nodeId,
  });
  const ledger = await journal.load();
  const committed = ledger.committed;
  if (!committed || committed.set.digest !== checkpointDigest) conflict("activation-checkpoint-mismatch");
  const scope = committed.set.scope;
  const metaDir = join(node.paths.spool, scope.checkpointId);
  const donePath = join(metaDir, "activated.json");
  const { readFile } = await import("node:fs/promises");
  try {
    const done = JSON.parse(await readFile(donePath, "utf8")) as { preservedDatabase: string };
    return { checkpointId: scope.checkpointId, preservedDatabase: done.preservedDatabase };
  } catch { /* not yet activated */ }
  const meta = JSON.parse(await readFile(join(metaDir, "activation.json"), "utf8")) as {
    summaries: Array<{ datasetId: string; summary: ManifestSummary }>;
    ingress: { enabled: boolean; domain: string | null };
  };
  const budget = new ReplicationBudget(config.rateBytesPerSecond);
  const prefix = scope.checkpointId.replaceAll("-", "").slice(0, 12);
  // 1. File datasets: materialize the verified tree, then publish it.
  // Mounted folders (/DATA, /stacks in Docker) cannot be renamed, so
  // those swap in place; see publish-dataset.ts.
  for (const dataset of datasets) {
    if (dataset.kind === "database-checkpoint") continue;
    const live = config.sourceRoots[dataset.datasetId];
    const staging = join(config.stagingRoots[dataset.datasetId], scope.checkpointId);
    const summary = meta.summaries.find(item => item.datasetId === dataset.datasetId)?.summary;
    if (!live || !summary) conflict("activation-dataset-missing", `dataset=${dataset.datasetId}`);
    const paths = await datasetPublishPaths(live, prefix);
    await clearFreshDatasetTree(paths.fresh);
    await privateDir(paths.fresh);
    await budget.run(signal, async () => undefined, async gate =>
      materializeDataset({
        staging: await inspectManagedRoot(staging),
        destination: await inspectManagedRoot(paths.fresh),
        scope: { ...scope, datasetId: dataset.datasetId },
        expectedSummary: summary, maxSpoolBytes: dataset.maxSpoolBytes,
        gate, signal, ownership: "current-user",
      }));
    await publishMaterializedDataset({ live, paths });
  }
  // 2. Database swap via a maintenance connection; marker read from stage.
  const { activateStagedDatabase, activateIngress } = await import("./activation");
  const { stagingDatabaseName } = await import("./database-stage-guard");
  const { Pool } = await import("pg");
  const url = new URL(serverEnv.DATABASE_URL);
  const production = decodeURIComponent(url.pathname.slice(1));
  const stageName = stagingDatabaseName(scope.checkpointId);
  const stageUrl = new URL(serverEnv.DATABASE_URL);
  stageUrl.pathname = `/${stageName}`;
  const stagePool = new Pool({ connectionString: stageUrl.toString(), max: 1 });
  stagePool.on("error", () => undefined);
  let markerCheckpointId: string;
  try {
    const rows = await stagePool.query(
      "SELECT checkpoint_id FROM homeio_ha_stage.marker");
    markerCheckpointId = String(rows.rows[0]?.checkpoint_id ?? "");
  } finally { await stagePool.end().catch(() => undefined); }
  const maintenanceUrl = new URL(serverEnv.DATABASE_URL);
  maintenanceUrl.pathname = "/postgres";
  const maintenance = new Pool({ connectionString: maintenanceUrl.toString(), max: 1 });
  maintenance.on("error", () => undefined);
  let preservedDatabase: string;
  try {
    ({ preservedDatabase } = await activateStagedDatabase({
      query: async (sql, params) => maintenance.query(sql, params as never[]),
      checkpointId: scope.checkpointId, productionDatabase: production,
      verifiedMarkerCheckpointId: markerCheckpointId,
    }));
  } finally { await maintenance.end().catch(() => undefined); }
  // 3. Ingress from staged desired state (token is node-local, re-encrypted).
  await activateIngress(meta.ingress);
  // 4. Apps that should be running per their compose restart policy.
  // Restore fenced Docker policies only now that ownership is verified
  // (signed grant marked by the caller); an unverified node keeps "no".
  const status = await refreshHaRuntime();
  if (!status.sharedWrites) conflict("activation-ownership-unverified");
  await restoreProtectedWorkloadRestartPolicies();
  noteWorkloadFenceHeld(false);
  const { listInstalledApps } = await import("@/lib/server/modules/apps/service");
  const { parseComposeFile } = await import(
    "@/lib/server/modules/docker/compose-parser");
  const apps = await listInstalledApps({ bypassCache: true }).catch(() => []);
  const toStart: string[] = [];
  for (const app of apps) {
    if (app.status === "running") continue;
    if (!app.composePath) conflict("activation-app-compose-missing", `app=${app.id}`);
    const parsed = parseComposeFile(await readFile(app.composePath, "utf8"));
    if (!parsed) conflict("activation-app-compose-unreadable", `app=${app.id}`);
    const wantsRunning = Object.values(parsed.services).some(service =>
      service.restart === "always" || service.restart === "unless-stopped" ||
      service.restart?.startsWith("on-failure"));
    if (wantsRunning) toStart.push(app.id);
  }
  if (toStart.length) await startWorkloads(toStart, signal);
  await writeFile(donePath, JSON.stringify({ preservedDatabase }), { mode: 0o600 });
  return { checkpointId: scope.checkpointId, preservedDatabase };
}
