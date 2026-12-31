import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { auditReasonFor, type HaAuditEvent } from "./audit";
import { assembleCheckpointSet, type CheckpointSet } from "./checkpoint-set";
import type { CheckpointReceipt } from "./checkpoint-receipt";
import {
  abortPreparedTransfer, acceptHandoff, completeHandoffPromotion,
  createHandoffAcknowledgment, createHandoffGrant, reconcileFormerSource,
  verifyHandoffAcknowledgment, type HandoffAcknowledgment, type HandoffGrant,
} from "./handoff";
import { advanceManualTransfer, prepareManualTransfer } from "./manual-transfer";
import type { NodeIdentity, PeerCertificate } from "./node-identity";
import type { CheckpointScope, ManifestSummary } from "./replica-manifest";
import { ClusterStateError, parseClusterState, type ClusterState } from "./state";

/**
 * Replication / manual-switchover coordinator.
 *
 * The coordinator owns sequencing, audit milestones, progress and recovery
 * classification; every byte-moving or workload-touching step is an injected
 * port implemented by the runtime adapters (existing HA transports, bundle
 * capture/restore, dataset materialization, Docker/ingress control). Ports
 * must fail closed: a rejected port aborts the operation at a durable
 * boundary and never advances ownership.
 *
 * Safety invariants enforced here:
 * - one operation at a time (process-local lock; durable journal is the
 *   cross-restart guard);
 * - final checkpoint only after quiesce, while the transfer is `prepared`;
 * - isolation recorded immediately after the target commits that checkpoint;
 * - grant signed only from the checkpointed stage, ack verified before
 *   `committed` is recorded;
 * - abort only before isolation; after isolation the only exits are
 *   completing the handoff or explicit fencing/recovery by an operator.
 * Automatic failover is deliberately absent: nothing here promotes on
 * heartbeat loss.
 */

const digest = z.string().regex(/^[a-f0-9]{64}$/);

export type HaDatasetPlan = {
  datasetId: string;
  kind: "files" | "stack" | "database-checkpoint";
  consistency: "quiesced" | "logical-dump";
  maxSpoolBytes: number;
};

export type HaProgress = {
  phase: "preflight" | "quiesce" | "capture" | "transfer" | "verify" |
    "isolate" | "handoff" | "activate" | "reconcile" | "done";
  datasetId?: string;
  bytesTransferred: number;
  bytesTotal: number;
  filesTransferred?: number;
  filesTotal?: number;
  startedAtMs: number;
};

export type AuditPort = { append(event: HaAuditEvent): Promise<unknown> };
export type StatePort = {
  load(): Promise<ClusterState>;
  /** CAS the state and advance the enrollment marker, in that order. */
  record(previous: ClusterState, next: ClusterState): Promise<ClusterState>;
};

/** Source-side ports (primary). */
export type SourcePorts = {
  state: StatePort;
  audit: AuditPort;
  local: NodeIdentity;
  trust(): Promise<PeerCertificate[]>;
  /** Stop protected workload writes + shared jobs; resolve when quiesced. */
  quiesce(signal: AbortSignal): Promise<void>;
  /** Resume workloads after an aborted (pre-isolation) transfer. */
  resume(signal: AbortSignal): Promise<void>;
  /** Capture one consistent checkpoint (recipient offer, bundle, inventories)
   * and return its set + signed receipt + per-dataset summaries. */
  captureCheckpoint(input: {
    scope: CheckpointScope; datasets: HaDatasetPlan[]; signal: AbortSignal;
    onProgress(progress: HaProgress): void;
  }): Promise<{ set: CheckpointSet; receipt: CheckpointReceipt;
    summaries: Array<{ datasetId: string; summary: ManifestSummary }> }>;
  /** Serve datasets to the target until it reports the checkpoint committed.
   * May report transfer economics (reused vs network bytes) for logging. */
  serveCheckpoint(input: {
    scope: CheckpointScope; receipt: CheckpointReceipt;
    summaries: Array<{ datasetId: string; summary: ManifestSummary }>;
    signal: AbortSignal; onProgress(progress: HaProgress): void;
  }): Promise<{
    reusedFiles: number; reusedBytes: number;
    transferredFiles: number; transferredBytes: number;
  } | void>;
  /** Deliver the grant; resolve with the target's signed acknowledgment
   * after it has promoted and activated. Reject on any uncertainty. */
  deliverGrant(grant: HandoffGrant, signal: AbortSignal): Promise<HandoffAcknowledgment>;
  /** Peer's locally committed checkpoint digest (authenticated), for
   * post-isolation recovery when the digest record was lost to a crash. */
  peerCheckpointDigest?(): Promise<string | null>;
};

/** Target-side ports (standby). */
export type TargetPorts = {
  state: StatePort;
  audit: AuditPort;
  local: NodeIdentity;
  trust(): Promise<PeerCertificate[]>;
  /** Fetch + verify + stage-restore + journal-commit one checkpoint.
   * Resolve with the committed set digest and evidence digests. */
  receiveCheckpoint(input: {
    receipt: CheckpointReceipt; signal: AbortSignal;
    onProgress(progress: HaProgress): void;
  }): Promise<{ setDigest: string; databaseValidationDigest: string; stagingSealDigest: string }>;
  /** Activate the committed checkpoint: materialized trees, staged DB swap,
   * workload start, ingress. Only called after promotion is durable. */
  activate(input: { checkpointDigest: string; signal: AbortSignal }): Promise<void>;
  /** Committed checkpoint digest currently held, or null. */
  committedCheckpointDigest(): Promise<string | null>;
};

function conflict(reason?: string, detail?: string): never {
  throw new ClusterStateError("conflict", reason, detail);
}

export function databaseValidationDigest(input: {
  scope: CheckpointScope; catalogDigest: string; bundleManifestDigest: string;
  ingressDigest: string; integrationsDigest: string;
}): string {
  for (const value of [input.catalogDigest, input.bundleManifestDigest,
    input.ingressDigest, input.integrationsDigest]) digest.parse(value);
  return createHash("sha256").update(JSON.stringify([
    "homeio-ha-database-validation-v1", input.scope, input.catalogDigest,
    input.bundleManifestDigest, input.ingressDigest, input.integrationsDigest,
  ])).digest("hex");
}

export function stagingSealDigest(input: {
  scope: CheckpointScope; layoutDigest: string;
  summaries: Array<{ datasetId: string; summary: ManifestSummary }>;
}): string {
  digest.parse(input.layoutDigest);
  const records = [...input.summaries]
    .sort((a, b) => a.datasetId < b.datasetId ? -1 : 1)
    .map(({ datasetId, summary }) => [datasetId, summary.digest, summary.entries,
      summary.files, summary.bytes, summary.largestFile]);
  if (!records.length || new Set(records.map(r => r[0])).size !== records.length) conflict();
  return createHash("sha256").update(JSON.stringify([
    "homeio-ha-staging-seal-v1", input.scope, input.layoutDigest, records,
  ])).digest("hex");
}

/** Divergence classification for a returning former primary. Never resolves
 * divergence automatically: divergent data is preserved for the operator. */
export function classifyReturn(input: {
  localState: ClusterState;
  authoritativeGeneration: number;
  authoritativePrimaryNodeId: string;
  localCommittedCheckpointDigest: string | null;
  authoritativeCheckpointDigest: string | null;
}): "quarantined-awaiting-reverse-sync" | "divergent-preserve" | "already-standby" | "blocked-unknown" {
  const state = parseClusterState(input.localState);
  if (!state.membership) return "blocked-unknown";
  if (state.role === "standby" &&
      state.membership.generation === input.authoritativeGeneration &&
      state.membership.primaryNodeId === input.authoritativePrimaryNodeId) {
    return "already-standby";
  }
  if (state.role === "quarantined" && state.operation?.stage === "committed" &&
      state.operation.targetNodeId === input.authoritativePrimaryNodeId) {
    return "quarantined-awaiting-reverse-sync";
  }
  if (state.role === "primary" || state.membership.generation > input.authoritativeGeneration ||
      (input.localCommittedCheckpointDigest !== null &&
       input.authoritativeCheckpointDigest !== null &&
       input.localCommittedCheckpointDigest !== input.authoritativeCheckpointDigest &&
       state.role !== "quarantined")) {
    return "divergent-preserve";
  }
  return "blocked-unknown";
}

/** Retention: keep committed + previous checkpoints and any pending one;
 * everything else is eligible for explicit cleanup. Pure decision only. */
export function checkpointRetention(input: {
  committedDigest: string | null;
  previousDigest: string | null;
  pendingDigest: string | null;
  candidateDigests: string[];
}): { keep: string[]; eligibleForCleanup: string[] } {
  const keep = new Set([input.committedDigest, input.previousDigest, input.pendingDigest]
    .filter((value): value is string => value !== null));
  const eligibleForCleanup: string[] = [];
  for (const candidate of input.candidateDigests) {
    digest.parse(candidate);
    if (!keep.has(candidate) && !eligibleForCleanup.includes(candidate)) {
      eligibleForCleanup.push(candidate);
    }
  }
  return { keep: [...keep], eligibleForCleanup };
}

let activeOperation: string | null = null;

async function withOperationLock<T>(operationId: string, run: () => Promise<T>): Promise<T> {
  // Re-entrant for the same operation (source and target coordinators are
  // normally separate processes; tests and single-host harnesses share one).
  if (activeOperation !== null && activeOperation !== operationId) {
    throw new ClusterStateError("busy", "operation-in-progress",
      "another copy/switch operation is already running on this computer");
  }
  const outermost = activeOperation === null;
  activeOperation = operationId;
  try { return await run(); } finally { if (outermost) activeOperation = null; }
}

export type SwitchoverResult = {
  operationId: string;
  checkpointDigest: string;
  generation: number;
};

/**
 * Planned manual switchover / failback, source-driven. The target side runs
 * `acceptSwitchover` when the grant is delivered (control-plane adapter).
 * On failure before isolation the transfer is aborted and workloads resumed;
 * on failure after isolation the source stays quarantined and the error
 * propagates — recovery is completing the handoff, never un-quarantining.
 */
export async function runManualSwitchover(options: {
  ports: SourcePorts;
  targetNodeId: string;
  kind: "switchover" | "failback";
  planDigest: string;
  previousCheckpointDigest: string | null;
  datasets: HaDatasetPlan[];
  homeioDatabaseDatasetId: string;
  signal: AbortSignal;
  onProgress?: (progress: HaProgress) => void;
}): Promise<SwitchoverResult> {
  const { ports, signal } = options;
  digest.parse(options.planDigest);
  if (!options.datasets.length ||
      !options.datasets.some(d => d.datasetId === options.homeioDatabaseDatasetId)) {
    conflict("dataset-offers-mismatch", "the saved copy plan has no database dataset");
  }
  const startedAtMs = Date.now();
  const progress = (phase: HaProgress["phase"], bytesTransferred = 0, bytesTotal = 0, datasetId?: string) =>
    options.onProgress?.({ phase, datasetId, bytesTransferred, bytesTotal, startedAtMs });

  const initial = parseClusterState(await ports.state.load());
  if (initial.role !== "primary") conflict("not-primary", `role=${initial.role}`);
  if (initial.operation) conflict("operation-in-progress", `stage=${initial.operation.stage}`);
  if (!initial.membership) conflict("peer-not-member");
  const prepared = prepareManualTransfer(initial, options.targetNodeId, options.kind);
  const operationId = prepared.operation!.id;

  return withOperationLock(operationId, async () => {
    let state = await ports.state.record(initial, prepared);
    let isolated = false;
    try {
      await ports.audit.append({ code: "handoff", result: "started", operationId,
        peerId: options.targetNodeId, generation: initial.membership!.generation });
      progress("quiesce");
      await ports.quiesce(signal);
      signal.throwIfAborted();

      const scope: CheckpointScope = {
        version: 1, clusterId: initial.membership!.clusterId,
        generation: initial.membership!.generation,
        sourceNodeId: initial.nodeId, targetNodeId: options.targetNodeId,
        checkpointId: randomUUID(),
        previousCheckpointDigest: options.previousCheckpointDigest,
        planDigest: options.planDigest,
      };
      progress("capture");
      const captured = await ports.captureCheckpoint({
        scope, datasets: options.datasets, signal,
        onProgress: p => options.onProgress?.(p),
      });
      // Independently reassemble the set from the returned summaries.
      const set = assembleCheckpointSet({
        scope, homeioDatabaseDatasetId: options.homeioDatabaseDatasetId,
        expectedDatasets: options.datasets.map(({ datasetId, kind, consistency }) =>
          ({ datasetId, kind, consistency })),
        manifests: captured.summaries.map(({ datasetId, summary }) =>
          ({ scope: { ...scope, datasetId }, summary })),
      });
      if (set.digest !== captured.set.digest) conflict("checkpoint-set-digest-mismatch");

      progress("transfer", 0, set.bytes);
      await ports.serveCheckpoint({
        scope, receipt: captured.receipt, summaries: captured.summaries, signal,
        onProgress: p => options.onProgress?.(p),
      });
      signal.throwIfAborted();

      // Target has committed the final checkpoint: record isolation, then
      // bind the checkpoint digest, then sign and deliver the grant.
      progress("isolate", set.bytes, set.bytes);
      const isolatedState = advanceManualTransfer(state, { type: "isolation-recorded", operationId });
      state = await ports.state.record(state, isolatedState);
      isolated = true;
      await ports.audit.append({ code: "isolation", result: "succeeded", operationId,
        peerId: options.targetNodeId, generation: state.membership!.generation });
      const checkpointed = advanceManualTransfer(state,
        { type: "checkpoint-recorded", operationId, digest: set.digest });
      state = await ports.state.record(state, checkpointed);

      progress("handoff", set.bytes, set.bytes);
      const grant = createHandoffGrant({ state, local: ports.local, trust: await ports.trust() });
      const ack = await ports.deliverGrant(grant, signal);
      verifyHandoffAcknowledgment({ acknowledgment: ack, grant, state, trust: await ports.trust() });
      const committed = advanceManualTransfer(state, { type: "handoff-recorded", operationId });
      state = await ports.state.record(state, committed);
      // durationMs is the apps-down window for a switchover: quiesce start
      // (operation start) through grant acknowledgment. Workloads stay down
      // on the source by design; the target activates before acking.
      await ports.audit.append({ code: "handoff", result: "succeeded", operationId,
        peerId: options.targetNodeId, generation: state.membership!.generation, bytes: set.bytes,
        durationMs: Date.now() - startedAtMs });
      progress("done", set.bytes, set.bytes);
      return { operationId, checkpointDigest: set.digest, generation: state.membership!.generation };
    } catch (error) {
      await ports.audit.append({ code: "handoff",
        result: signal.aborted ? "cancelled" : "failed", operationId,
        peerId: options.targetNodeId,
        reason: signal.aborted ? "cancelled"
          : error instanceof ClusterStateError ? auditReasonFor(error.reason)
          : isolated ? "ownership" : "interrupted",
      }).catch(() => undefined);
      if (!isolated) {
        // Pre-isolation failure: abort the journal and resume workloads.
        // If abort itself fails, stay prepared (startup-blocked) rather
        // than guessing.
        const before = parseClusterState(await ports.state.load());
        if (before.operation?.stage === "prepared" && before.operation.id === operationId) {
          // Never resume writers if the durable abort itself failed.
          const aborted = await ports.state.record(before, abortPreparedTransfer(before)).catch(() => null);
          if (aborted?.role === "primary" && !aborted.operation) {
            await ports.resume(new AbortController().signal).catch(() => undefined);
          }
        }
      }
      throw error;
    }
  });
}

/**
 * Post-isolation recovery: complete a handoff that failed after isolation
 * (grant delivery error, crash, target restart) instead of leaving the
 * former primary quarantined forever. Safe because ownership only moves
 * via the same signed grant + verified ack; this never un-quarantines the
 * source or restarts its workloads. Idempotent-ish: if the target already
 * promoted, grant redelivery must be rejected/acked by the target's own
 * state checks, and a verified ack is still required to record committed.
 */
export async function resumeManualSwitchover(options: {
  ports: SourcePorts;
  signal: AbortSignal;
  onProgress?: (progress: HaProgress) => void;
}): Promise<SwitchoverResult> {
  const { ports, signal } = options;
  const startedAtMs = Date.now();
  const initial = parseClusterState(await ports.state.load());
  const op = initial.operation;
  if (!op || (op.stage !== "isolated" && op.stage !== "checkpointed")) {
    conflict("operation-in-progress", `stage=${op?.stage ?? "none"}; there is no interrupted switch to resume`);
  }
  return withOperationLock(op.id, async () => {
    let state = parseClusterState(await ports.state.load());
    if (state.operation?.id !== op.id) conflict("operation-in-progress", "the switch operation changed while resuming");
    if (state.operation.stage === "isolated") {
      // Crash between isolation and checkpoint-recorded: the final
      // checkpoint was already committed on the target before isolation
      // was recorded, so its authenticated journal head is that digest.
      const peerDigest = await ports.peerCheckpointDigest?.().catch(() => null);
      if (!peerDigest || !digest.safeParse(peerDigest).success) {
        conflict("peer-checkpoint-pending", "the backup computer has no committed final copy to resume the switch with");
      }
      state = await ports.state.record(state, advanceManualTransfer(state,
        { type: "checkpoint-recorded", operationId: op.id, digest: peerDigest }));
    }
    await ports.audit.append({ code: "recovery", result: "started",
      operationId: op.id, peerId: op.targetNodeId,
      generation: state.membership!.generation });
    options.onProgress?.({ phase: "handoff", bytesTransferred: 0, bytesTotal: 0, startedAtMs });
    const grant = createHandoffGrant({ state, local: ports.local, trust: await ports.trust() });
    const ack = await ports.deliverGrant(grant, signal);
    verifyHandoffAcknowledgment({ acknowledgment: ack, grant, state, trust: await ports.trust() });
    const committed = advanceManualTransfer(state, { type: "handoff-recorded", operationId: op.id });
    state = await ports.state.record(state, committed);
    await ports.audit.append({ code: "recovery", result: "succeeded",
      operationId: op.id, peerId: op.targetNodeId,
      generation: state.membership!.generation });
    options.onProgress?.({ phase: "done", bytesTransferred: 0, bytesTotal: 0, startedAtMs });
    return { operationId: op.id, checkpointDigest: state.operation?.checkpointDigest ?? "",
      generation: state.membership!.generation };
  });
}

/**
 * Target side of a planned switchover: verify the grant against the locally
 * committed checkpoint, record both promotion steps durably, activate, and
 * return the signed acknowledgment. Activation failure after promotion
 * leaves this node primary-but-not-serving (fail closed); it never hands
 * ownership back automatically.
 */
export async function acceptSwitchover(options: {
  ports: TargetPorts;
  grant: unknown;
  signal: AbortSignal;
  onProgress?: (progress: HaProgress) => void;
}): Promise<HandoffAcknowledgment> {
  const { ports, signal } = options;
  const startedAtMs = Date.now();
  const committedDigest = await ports.committedCheckpointDigest();
  if (!committedDigest) conflict("peer-checkpoint-pending", "this computer has no committed copy to switch to; copy the latest data first");
  const initial = parseClusterState(await ports.state.load());
  if (initial.role !== "standby") conflict("not-primary", `role=${initial.role}; only the backup computer can accept a switch`);
  if (initial.operation) conflict("operation-in-progress", `stage=${initial.operation.stage}`);
  const operationId = (options.grant as { payload?: { operationId?: string } })?.payload?.operationId;
  if (!operationId) conflict("control-peer-mismatch", "the switch grant carries no operation id");
  return withOperationLock(operationId, async () => {
    const trust = await ports.trust();
    const accepted = acceptHandoff({
      grant: options.grant, state: initial, local: ports.local, trust,
      committedCheckpointDigest: committedDigest,
    });
    let state = await ports.state.record(initial, accepted);
    const promoted = completeHandoffPromotion({
      grant: options.grant, state, local: ports.local, trust: await ports.trust(),
      committedCheckpointDigest: committedDigest,
    });
    state = await ports.state.record(state, promoted);
    await ports.audit.append({ code: "activation", result: "started",
      generation: state.membership!.generation });
    options.onProgress?.({ phase: "activate", bytesTransferred: 0, bytesTotal: 0, startedAtMs });
    try {
      await ports.activate({ checkpointDigest: committedDigest, signal });
    } catch (error) {
      await ports.audit.append({ code: "activation", result: "failed",
        reason: "io", generation: state.membership!.generation }).catch(() => undefined);
      throw error;
    }
    await ports.audit.append({ code: "activation", result: "succeeded",
      generation: state.membership!.generation });
    options.onProgress?.({ phase: "done", bytesTransferred: 0, bytesTotal: 0, startedAtMs });
    return createHandoffAcknowledgment({ grant: options.grant, state, local: ports.local });
  });
}

/** Former-source reconciliation after verified reverse replication. */
export async function reconcileSource(options: {
  ports: Pick<SourcePorts, "state" | "audit">;
  reverseCheckpointDigest: string;
  reverseCheckpointSourceNodeId: string;
}): Promise<ClusterState> {
  const initial = parseClusterState(await options.ports.state.load());
  const next = reconcileFormerSource({
    state: initial,
    reverseCheckpointDigest: options.reverseCheckpointDigest,
    reverseCheckpointSourceNodeId: options.reverseCheckpointSourceNodeId,
  });
  const recorded = await options.ports.state.record(initial, next);
  await options.ports.audit.append({ code: "recovery", result: "succeeded",
    generation: recorded.membership!.generation });
  return recorded;
}

/** Ordinary (non-handoff) replication: capture + serve one checkpoint while
 * remaining primary. Used by the scheduler and manual "sync now".
 *
 * Apps-down window: the caller (service sync-now) quiesces workloads before
 * this runs and resumes them only after it returns, because capture
 * inventories the live file tree and serve reads changed files from it —
 * resuming between capture and serve would let writers mutate files the
 * signed manifest already describes (the transfer would then fail closed
 * on metadata mismatch, or worse, need a snapshot copy this design does
 * not yet make). Incremental transfer shrinks the serve phase to changed
 * bytes; capture still hashes the whole tree. `captureMs`/`transferMs`
 * (and the audit `durationMs`) measure the window so operators can see
 * which phase dominates. See docs/HA.md "Checkpoints". */
export async function runReplication(options: {
  ports: SourcePorts;
  targetNodeId: string;
  planDigest: string;
  previousCheckpointDigest: string | null;
  datasets: HaDatasetPlan[];
  homeioDatabaseDatasetId: string;
  signal: AbortSignal;
  onProgress?: (progress: HaProgress) => void;
}): Promise<{
  checkpointDigest: string; bytes: number;
  captureMs: number; transferMs: number;
  reusedBytes: number | null; transferredBytes: number | null;
}> {
  const { ports, signal } = options;
  digest.parse(options.planDigest);
  const initial = parseClusterState(await ports.state.load());
  if (initial.role !== "primary") conflict("not-primary", `role=${initial.role}`);
  if (initial.operation) conflict("operation-in-progress", `stage=${initial.operation.stage}`);
  if (!initial.membership || !initial.membership.members.includes(options.targetNodeId)) {
    conflict("peer-not-member");
  }
  const startedAtMs = Date.now();
  return withOperationLock(randomUUID(), async () => {
    const scope: CheckpointScope = {
      version: 1, clusterId: initial.membership!.clusterId,
      generation: initial.membership!.generation,
      sourceNodeId: initial.nodeId, targetNodeId: options.targetNodeId,
      checkpointId: randomUUID(),
      previousCheckpointDigest: options.previousCheckpointDigest,
      planDigest: options.planDigest,
    };
    await ports.audit.append({ code: "replication", result: "started",
      peerId: options.targetNodeId, generation: scope.generation });
    try {
      const captureStartedAtMs = Date.now();
      const captured = await ports.captureCheckpoint({
        scope, datasets: options.datasets, signal,
        onProgress: p => options.onProgress?.(p),
      });
      const captureMs = Date.now() - captureStartedAtMs;
      const set = assembleCheckpointSet({
        scope, homeioDatabaseDatasetId: options.homeioDatabaseDatasetId,
        expectedDatasets: options.datasets.map(({ datasetId, kind, consistency }) =>
          ({ datasetId, kind, consistency })),
        manifests: captured.summaries.map(({ datasetId, summary }) =>
          ({ scope: { ...scope, datasetId }, summary })),
      });
      if (set.digest !== captured.set.digest) conflict("checkpoint-set-digest-mismatch");
      options.onProgress?.({ phase: "transfer", bytesTransferred: 0,
        bytesTotal: set.bytes, startedAtMs });
      const transferStartedAtMs = Date.now();
      const transfer = await ports.serveCheckpoint({
        scope, receipt: captured.receipt, summaries: captured.summaries, signal,
        onProgress: p => options.onProgress?.(p),
      });
      const transferMs = Date.now() - transferStartedAtMs;
      await ports.audit.append({ code: "replication", result: "succeeded",
        peerId: options.targetNodeId, generation: scope.generation,
        // Log bytes actually sent, not the whole checkpoint size:
        // unchanged files reused on the backup never crossed the network,
        // so an incremental copy must not look like a full re-send.
        bytes: transfer ? transfer.transferredBytes : set.bytes,
        durationMs: Date.now() - startedAtMs });
      options.onProgress?.({ phase: "done", bytesTransferred: set.bytes,
        bytesTotal: set.bytes, startedAtMs });
      return {
        checkpointDigest: set.digest, bytes: set.bytes, captureMs, transferMs,
        reusedBytes: transfer ? transfer.reusedBytes : null,
        transferredBytes: transfer ? transfer.transferredBytes : null,
      };
    } catch (error) {
      await ports.audit.append({ code: "replication",
        result: signal.aborted ? "cancelled" : "failed",
        peerId: options.targetNodeId, generation: scope.generation,
        reason: signal.aborted ? "cancelled"
          : error instanceof ClusterStateError ? auditReasonFor(error.reason) : "interrupted",
      }).catch(() => undefined);
      throw error;
    }
  });
}

/**
 * Periodic replication scheduler. Demand-driven: no timer exists until
 * started with a configured interval, ticks never overlap, and a tick that
 * finds this node is not the verified primary does nothing. Disabled HA
 * never starts it. One scheduler per process: starting a new one replaces
 * the old (interval changes apply immediately, no restart), and the real
 * next tick time is tracked for the honest "Next copy" display.
 */
export type ReplicationScheduleState = {
  intervalMinutes: number;
  nextTickAtMs: number;
  running: boolean;
};

let activeScheduler: {
  state: ReplicationScheduleState;
  stop: () => void;
} | null = null;

export function getReplicationScheduleState(): ReplicationScheduleState | null {
  return activeScheduler ? { ...activeScheduler.state } : null;
}

export function stopReplicationScheduler(): void {
  activeScheduler?.stop();
  activeScheduler = null;
}

/** Delay until the next automatic copy. Copies are spaced by the
 * interval from their start; a copy that overruns its interval is
 * followed by a full interval gap, never a back-to-back catch-up burst
 * (a 50-second copy on a 1-minute interval used to restart ~10 seconds
 * after finishing, pausing apps almost continuously). Pure for tests. */
export function nextReplicationDelayMs(input: {
  startedAtMs: number; finishedAtMs: number; intervalMinutes: number;
}): number {
  const intervalMs = input.intervalMinutes * 60_000;
  const elapsed = Math.max(0, input.finishedAtMs - input.startedAtMs);
  return elapsed >= intervalMs ? intervalMs : intervalMs - elapsed;
}

export function startReplicationScheduler(options: {
  intervalMinutes: number;
  isPrimary: () => Promise<boolean>;
  run: (signal: AbortSignal) => Promise<void>;
  onError?: (error: unknown) => void;
}): { stop: () => void; tickNow: () => Promise<void> } {
  if (!Number.isInteger(options.intervalMinutes) ||
      options.intervalMinutes < 1 || options.intervalMinutes > 24 * 60) conflict();
  stopReplicationScheduler();
  let running = false;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const state: ReplicationScheduleState = {
    intervalMinutes: options.intervalMinutes,
    nextTickAtMs: Date.now() + options.intervalMinutes * 60_000,
    running: false,
  };
  const schedule = (delayMs: number) => {
    if (stopped) return;
    if (timer) clearTimeout(timer);
    state.nextTickAtMs = Date.now() + delayMs;
    timer = setTimeout(() => { void tick(); }, delayMs);
    timer.unref?.();
  };
  const tick = async () => {
    if (running || stopped) return;
    running = true;
    state.running = true;
    const startedAtMs = Date.now();
    // While running, the earliest next copy is one interval after this
    // one started; finishing late pushes it out (see delay helper).
    state.nextTickAtMs = startedAtMs + options.intervalMinutes * 60_000;
    try {
      if (await options.isPrimary()) {
        await options.run(AbortSignal.timeout(12 * 60 * 60_000));
      }
    } catch (error) {
      options.onError?.(error);
    } finally {
      running = false;
      state.running = false;
      schedule(nextReplicationDelayMs({
        startedAtMs, finishedAtMs: Date.now(),
        intervalMinutes: options.intervalMinutes,
      }));
    }
  };
  schedule(options.intervalMinutes * 60_000);
  const stop = () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    if (activeScheduler?.state === state) activeScheduler = null;
  };
  activeScheduler = { state, stop };
  return { stop, tickNow: tick };
}
