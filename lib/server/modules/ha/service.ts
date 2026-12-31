import "server-only";

import type { HaEnrollmentStatus } from "@/lib/shared/contracts/ha";

import { serverEnv } from "@/lib/server/env";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import packageJson from "@/package.json";
import { join } from "node:path";
import { lstat, mkdir } from "node:fs/promises";
import { completePrimaryAdmission } from "./primary-admission";
import { HaAuditStore } from "./audit";
import { startBootstrapListener } from "./bootstrap-transport";
import { EnrollmentMarkerStore, markerForState } from "./enrollment-marker";
import { encodeJoinCode } from "./join-code";
import { JoinIntentStore } from "./join-intent";
import { inspectPeerCertificate, NodeIdentityStore, type NodeIdentity } from "./node-identity";
import { PairingStore, type PairingScope } from "./pairing";
import { assertLocalPrivateEndpoint, parsePrivateEndpoint, type PrivateEndpoint } from "./private-endpoint";
import { pgPool } from "@/lib/server/db/postgres";
import {
  beginHaStateTransition, haEnabled, haPaths, haSharedWritesAllowed,
  markHaGrantOwnership, refreshHaRuntime, setHaOwnershipVerifier,
} from "./runtime";
import {
  ClusterStateError, parseClusterState, replicaTargetAllowed, validateSuccessor,
  type ClusterState,
} from "./state";
import { ClusterStateStore } from "./state-store";
import {
  activateCheckpointAdapter, captureCheckpointAdapter, operationalContext,
  quiesceWorkloads, receiveCheckpointAdapter, serveCheckpointAdapter, startWorkloads,
  type HaAdapterConfig, type QuiescedWorkloads,
} from "./adapters";
import { inspectHaDatabase } from "./database-inventory";
import { probePeerStatus } from "./operational-status";
import {
  buildPreflightEvidence, collectSourcePreflight, collectTargetPreflight, localCapabilities,
} from "./preflight-collector";
import { HaConfigStore, parseHaConfig, type HaConfig } from "./config";
import {
  acceptSwitchover, resumeManualSwitchover, runManualSwitchover, runReplication,
  type SourcePorts, type TargetPorts,
} from "./coordinator";
import { sendHaControlMessage, startHaControlListener, type HaControlMessage } from "./control-transport";
import { ReplicaCheckpointJournal } from "./checkpoint-journal";
import { checkpointScopeSchema } from "./replica-manifest";
import { RecipientAdmissionStore, validateRecipientRequest } from "./recipient-admission";
import { durableRecipientOffer } from "./secret-envelope";
import { completeStandbyAdmission } from "./standby-admission";

/**
 * Native HA enrollment service: provision node-local records, create a
 * cluster from a standalone install, issue a short-lived join code, claim a
 * join code, and inspect/revoke pending peers. Admission (preflight approval
 * -> membership) remains a separate explicit step; nothing here admits a
 * member, transfers data, or starts workloads on a standby.
 */
export type HaNode = {
  paths: NonNullable<ReturnType<typeof haPaths>>;
  stateStore: ClusterStateStore;
  markerStore: EnrollmentMarkerStore;
  identityStore: NodeIdentityStore;
  pairing: PairingStore;
  audit: HaAuditStore;
  joinIntent: JoinIntentStore;
  state: ClusterState;
  identity: NodeIdentity;
};

function conflict(): never { throw new ClusterStateError("conflict"); }

async function ensurePrivateDirectory(path: string) {
  await mkdir(path, { recursive: true, mode: 0o700 });
}

/** Provision/load this node's HA records. Explicit admin action only; never
 * called on boot, and missing records inside an initialized tree are never
 * silently regenerated (stores fail closed). */
export async function provisionHaNode(): Promise<HaNode> {
  if (!haEnabled()) conflict();
  const paths = haPaths();
  if (!paths) conflict();
  // Record stores create their own private directories on initialize and
  // fail closed if a record later disappears, so only plain spool/stage
  // roots are pre-created here.
  for (const dir of [paths.root, paths.recipient, paths.stage, paths.spool]) {
    await ensurePrivateDirectory(dir);
  }
  const stateStore = new ClusterStateStore(paths.state);
  let state: ClusterState;
  try {
    state = await stateStore.load();
  } catch (error) {
    if ((error as ClusterStateError).code !== "missing") throw error;
    // Missing state must never create a new identity over an enrolled or
    // partially initialized node. Check independent evidence before init.
    for (const path of [paths.marker, paths.identity, paths.pairing, paths.joinIntent, paths.audit]) {
      try { await lstat(path); conflict(); }
      catch (statError) {
        if ((statError as NodeJS.ErrnoException).code !== "ENOENT") throw statError;
      }
    }
    state = await stateStore.initialize();
  }
  const identityStore = new NodeIdentityStore(paths.identity);
  let identity: NodeIdentity;
  try {
    identity = await identityStore.load(state.nodeId);
  } catch (error) {
    if ((error as ClusterStateError).code !== "missing") throw error;
    identity = await identityStore.initialize(state.nodeId);
  }
  const pairing = new PairingStore(paths.pairing);
  await pairing.initialize().catch((error) => {
    if ((error as ClusterStateError).code !== "conflict") throw error;
  });
  const audit = new HaAuditStore(paths.audit, state.nodeId);
  await audit.initialize().catch((error) => {
    if ((error as ClusterStateError).code !== "conflict") throw error;
  });
  const joinIntent = new JoinIntentStore(paths.joinIntent);
  await joinIntent.initialize().catch((error) => {
    if ((error as ClusterStateError).code !== "conflict") throw error;
  });
  return {
    paths, stateStore, identityStore, pairing, audit, joinIntent, state, identity,
    markerStore: new EnrollmentMarkerStore(paths.marker, paths.state),
  };
}

/** Durable state transition: CAS first, then marker advance. A crash between
 * the two leaves a mismatch that blocks shared writes (by design). */
export async function recordHaState(
  node: HaNode, previous: ClusterState, next: ClusterState,
): Promise<ClusterState> {
  const finish = beginHaStateTransition();
  try {
    const recorded = await node.stateStore.compareAndSwap(previous.revision, next);
    if (recorded.membership) {
      if (previous.membership) {
        await node.markerStore.advance(markerForState(previous), recorded);
      } else {
        await node.markerStore.initialize(recorded);
      }
    }
    node.state = recorded;
    return recorded;
  } finally {
    finish();
    await refreshHaRuntime().catch(() => undefined);
  }
}

/** Standalone -> single-member primary (generation 1). The node keeps
 * serving; a standby joins later through the join-code flow. */
export async function createHaCluster(): Promise<ClusterState> {
  const node = await provisionHaNode();
  const state = parseClusterState(await node.stateStore.load());
  if (state.role !== "standalone" || state.membership || state.operation || await node.joinIntent.load()) conflict();
  const next = validateSuccessor(state, {
    ...state, revision: state.revision + 1, role: "primary",
    membership: {
      clusterId: randomUUID(), generation: 1,
      primaryNodeId: state.nodeId, members: [state.nodeId],
    },
  });
  const recorded = await recordHaState(node, state, next);
  await node.audit.append({ code: "membership", result: "succeeded", generation: 1 });
  return recorded;
}

function pairingScope(node: HaNode, state: ClusterState): PairingScope {
  if (state.role !== "primary" || state.operation || !state.membership) conflict();
  return {
    clusterId: state.membership.clusterId,
    primaryNodeId: state.nodeId,
    generation: state.membership.generation,
    primaryCertificatePin: inspectPeerCertificate(node.identity.certificate, state.nodeId).pin,
  };
}

let bootstrapListener: { close: () => Promise<void> } | null = null;

/** Issue a single-use join code (<=10 min) and open the bounded private
 * bootstrap listener for exactly that invitation. The code is a secret:
 * return it only to the authenticated admin response, never log it. */
export async function issueHaJoinCode(endpointInput: unknown): Promise<{
  code: string; expiresAt: number; invitationId: string;
}> {
  const endpoint: PrivateEndpoint = assertLocalPrivateEndpoint(parsePrivateEndpoint(endpointInput));
  const node = await provisionHaNode();
  const state = parseClusterState(await node.stateStore.load());
  const scope = pairingScope(node, state);
  const { invitation, token } = await node.pairing.issue(scope);
  if (bootstrapListener) await bootstrapListener.close().catch(() => undefined);
  try {
    bootstrapListener = await startBootstrapListener({
      endpoint, local: node.identity, invitation, pairing: node.pairing,
      loadState: () => node.stateStore.load(),
    });
  } catch (error) {
    // No code was delivered. Cancel only this exact invitation, never reset the ledger.
    await node.pairing.cancelUnclaimed(scope, invitation.id);
    throw error;
  }
  const code = encodeJoinCode({
    invitation, token, certificate: node.identity.certificate, endpoint,
  });
  await node.audit.append({ code: "pairing", result: "started", generation: scope.generation });
  return { code, expiresAt: invitation.expiresAt, invitationId: invitation.id };
}

/** Joining node: persist intent, then claim. Unknown outcomes stay
 * "claiming" and are never retried automatically. */
export async function claimHaJoinCode(code: unknown): Promise<{ status: "claimed" }> {
  const node = await provisionHaNode();
  const state = parseClusterState(await node.stateStore.load());
  if (state.role !== "standalone" || state.membership) conflict();
  try {
    if (await node.joinIntent.alreadyClaimed(code, node.identity, state)) return { status: "claimed" };
    await node.joinIntent.prepare(code, node.identity, state);
    await node.joinIntent.claim(code, node.identity, state);
    await node.audit.append({ code: "pairing", result: "succeeded" });
    return { status: "claimed" };
  } finally {
    // Provisioning changes the durable standalone identity even if claiming
    // fails. Do not show a cached, unprovisioned node alongside claimed status.
    await refreshHaRuntime().catch(() => undefined);
  }
}

/** Read only existing enrollment records; a status poll never provisions a node. */
export async function getHaEnrollmentStatus(): Promise<HaEnrollmentStatus> {
  const paths = haPaths();
  if (!haEnabled() || !paths) return { status: "none" };
  try {
    const state = await new ClusterStateStore(paths.state).load();
    if (state.role === "standalone") {
      try { await lstat(paths.joinIntent); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return { status: "none" };
        throw error;
      }
      const intent = await new JoinIntentStore(paths.joinIntent).load();
      return intent ? { status: intent.status } : { status: "none" };
    }
    if (state.role !== "primary" || state.operation || !state.membership) return { status: "none" };
    const identity = await new NodeIdentityStore(paths.identity).load(state.nodeId);
    return await new PairingStore(paths.pairing).enrollmentStatus({
      clusterId: state.membership.clusterId, primaryNodeId: state.nodeId,
      generation: state.membership.generation,
      primaryCertificatePin: inspectPeerCertificate(identity.certificate, state.nodeId).pin,
    });
  } catch (error) {
    // A fresh node has no state directory; a damaged/busy record is not an empty enrollment.
    try { await lstat(paths.state); }
    catch (statError) {
      if ((statError as NodeJS.ErrnoException).code === "ENOENT" &&
          error instanceof ClusterStateError && error.code === "missing") return { status: "none" };
    }
    return { status: "unavailable" };
  }
}

export async function pendingHaPeer(): Promise<{
  invitationId: string; nodeId: string; certificatePin: string; certificate: string;
} | null> {
  const node = await provisionHaNode();
  const state = parseClusterState(await node.stateStore.load());
  const pending = await node.pairing.pending(pairingScope(node, state));
  if (!pending) return null;
  return {
    invitationId: pending.invitationId, nodeId: pending.nodeId,
    certificatePin: pending.certificate ? inspectPeerCertificate(pending.certificate, pending.nodeId).pin : "",
    certificate: pending.certificate ?? "",
  };
}

/** The UI can cancel a code only before it has been claimed. */
export async function cancelUnusedHaInvitation(invitationId: string): Promise<void> {
  const node = await provisionHaNode();
  const state = await node.stateStore.load();
  await node.pairing.cancelUnclaimed(pairingScope(node, state), invitationId);
  await node.audit.append({ code: "pairing", result: "cancelled", generation: state.membership?.generation });
}

export async function cancelHaInvitation(invitationId: string): Promise<void> {
  const node = await provisionHaNode();
  const state = parseClusterState(await node.stateStore.load());
  await node.pairing.cancel(pairingScope(node, state), invitationId);
  await node.audit.append({ code: "pairing", result: "cancelled", generation: state.membership?.generation });
}

/**
 * Primary-side admission: stage approval against fresh preflight evidence,
 * record the membership generation adding exactly the pending peer, activate
 * trust, and return the signed admission receipt for delivery to the standby
 * (control plane or admin transfer; the receipt is signed and expiring).
 */
export async function approveHaPeer(options: {
  invitationId: string;
  certificate: string;
  evidence: unknown;
}) {
  const node = await provisionHaNode();
  const finish = beginHaStateTransition();
  try {
    const { state, receipt } = await completePrimaryAdmission(node, options);
    node.state = state;
    await node.audit.append({ code: "admission", result: "started", peerId: receipt.payload.targetNodeId,
      generation: state.membership!.generation });
    return receipt;
  } finally {
    finish();
    await refreshHaRuntime().catch(() => undefined);
  }
}

/**
 * Standby-side admission: approve the same preflight evidence locally,
 * persist and verify the signed receipt, write marker before standby state
 * (interruption blocks), install roster trust, return signed ack.
 */
export async function acceptHaAdmission(options: {
  receipt: unknown;
  evidence: unknown;
}) {
  const node = await provisionHaNode();
  const finish = beginHaStateTransition();
  try {
    const { state, acknowledgment } = await completeStandbyAdmission(node, options.receipt, options.evidence);
    node.state = state;
    await node.audit.append({ code: "admission", result: "succeeded",
      generation: state.membership!.generation });
    return acknowledgment;
  } finally {
    finish();
    await refreshHaRuntime().catch(() => undefined);
  }
}

/** Primary-side: record the standby's signed admission acknowledgment.
 * No further invitation is issued until this completes (pairing enforces). */
export async function acknowledgeHaAdmission(options: {
  receipt: unknown;
  acknowledgment: unknown;
  invitationId: string;
}): Promise<void> {
  const node = await provisionHaNode();
  const state = parseClusterState(await node.stateStore.load());
  await node.pairing.acknowledgeAdmission(
    state, node.identity, options.receipt, options.acknowledgment, options.invitationId,
  );
  await node.audit.append({ code: "admission", result: "succeeded",
    generation: state.membership?.generation });
  if (bootstrapListener) {
    await bootstrapListener.close().catch(() => undefined);
    bootstrapListener = null;
  }
}

async function adapterConfig(node: HaNode): Promise<{ config: HaConfig; adapter: HaAdapterConfig }> {
  const config = await new HaConfigStore(node.paths.config).load();
  if (!config) conflict();
  const localEndpoint = config.localEndpoint ?? (serverEnv.HOMEIO_HA_LISTEN_HOST
    ? { host: serverEnv.HOMEIO_HA_LISTEN_HOST, port: config.peerEndpoint.port }
    : null);
  if (!localEndpoint) conflict();
  return { config, adapter: {
    // Both endpoint forms: localEndpoint is this node's configured bind
    // endpoint (dataset listeners derive from it); localHost is the raw
    // HOMEIO_HA_LISTEN_HOST the admission hardening validates against.
    peerEndpoint: config.peerEndpoint, localEndpoint,
    localHost: serverEnv.HOMEIO_HA_LISTEN_HOST,
    ...(config.photoEmbeddingDimensions
      ? { photoEmbeddingDimensions: config.photoEmbeddingDimensions } : {}),
    sourceRoots: config.sourceRoots,
    stagingRoots: config.stagingRoots, planDigest: config.planDigest,
    layoutDigest: config.layoutDigest, maxBundleBytes: config.maxBundleBytes,
    ...(config.rateBytesPerSecond ? { rateBytesPerSecond: config.rateBytesPerSecond } : {}),
  } };
}

export async function getHaConfig(): Promise<HaConfig | null> {
  const paths = haPaths();
  if (!haEnabled() || !paths) return null;
  return new HaConfigStore(paths.config).load();
}

export async function saveHaConfig(input: unknown): Promise<HaConfig> {
  const node = await provisionHaNode();
  const parsed = parseHaConfig(input);
  const state = parseClusterState(await node.stateStore.load());
  if (parsed.peerNodeId === state.nodeId) conflict();
  if (!state.membership?.members.includes(parsed.peerNodeId)) {
    // Pre-admission: peer must be the pending claimant (primary side) or
    // the primary named in our join intent (standby side).
    const pending = state.role === "primary"
      ? await node.pairing.pending(pairingScope(node, state)).catch(() => null) : null;
    const intent = await node.joinIntent.load().catch(() => null);
    if (pending?.nodeId !== parsed.peerNodeId && intent?.primaryNodeId !== parsed.peerNodeId) {
      conflict();
    }
  }
  const saved = await new HaConfigStore(node.paths.config).save(parsed);
  await node.audit.append({ code: "membership", result: "succeeded",
    peerId: parsed.peerNodeId, generation: state.membership?.generation });
  return saved;
}

function statePort(node: HaNode) {
  return {
    load: () => node.stateStore.load(),
    record: (previous: ClusterState, next: ClusterState) => recordHaState(node, previous, next),
  };
}

async function trust(node: HaNode) {
  return node.pairing.activeTrust(await node.stateStore.load(), "handoff");
}

async function localCheckpointLedger(node: HaNode) {
  const state = parseClusterState(await node.stateStore.load());
  if (!state.membership) conflict();
  try {
    return await new ReplicaCheckpointJournal(node.paths.journal, {
      clusterId: state.membership.clusterId, targetNodeId: state.nodeId,
    }).load();
  } catch (error) {
    if ((error as ClusterStateError).code === "missing") return null;
    throw error;
  }
}
function recipientAdmission(node: HaNode) {
  return new RecipientAdmissionStore(join(node.paths.root, "recipient-admission"));
}
async function localCheckpointStatus(node: HaNode): Promise<{ committedCheckpointDigest: string | null; pending: boolean }> {
  const ledger = await localCheckpointLedger(node);
  const reservation = await recipientAdmission(node).load();
  return {
    committedCheckpointDigest: ledger?.committed?.set.digest ?? null,
    pending: Boolean(ledger?.pending || (reservation && reservation.checkpointId !== ledger?.committed?.set.scope.checkpointId)),
  };
}

/** Outbound history is owned by the receiving node, not our inbound journal. */
export function parsePeerCheckpointStatus(value: unknown): string | null {
  const status = z.strictObject({
    committedCheckpointDigest: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
    pending: z.boolean(),
  }).safeParse(value);
  if (!status.success || status.data.pending) conflict();
  return status.data.committedCheckpointDigest;
}

async function remotePreviousDigest(node: HaNode, config: HaConfig): Promise<string | null> {
  return parsePeerCheckpointStatus(await sendHaControlMessage({
    ...operationalContext(node), endpoint: config.peerEndpoint,
    targetNodeId: config.peerNodeId, kind: "checkpoint-status", payload: {},
    signal: AbortSignal.timeout(30_000),
  }));
}

function sourcePorts(node: HaNode, config: HaConfig, adapter: HaAdapterConfig): SourcePorts {
  // Signal-aware snapshot form: quiesce waits for terminal lifecycle
  // states and records tunnel state; resume (startWorkloads) restarts
  // exactly those apps and restores the tunnel if it was running.
  const stopped: QuiescedWorkloads = { appIds: [], tunnelRunning: false };
  return {
    state: statePort(node), audit: node.audit, local: node.identity,
    trust: () => trust(node),
    quiesce: signal => quiesceWorkloads(stopped, signal),
    resume: signal => startWorkloads(stopped, signal),
    captureCheckpoint: captureCheckpointAdapter(node, adapter),
    serveCheckpoint: serveCheckpointAdapter(node, adapter, config.datasets),
    peerCheckpointDigest: () => remotePreviousDigest(node, config),
    deliverGrant: async grant => sendHaControlMessage({
      ...operationalContext(node), endpoint: config.peerEndpoint,
      targetNodeId: config.peerNodeId, kind: "handoff-grant", payload: grant,
      signal: AbortSignal.timeout(15 * 60_000), deadlineMs: 15 * 60_000,
    }) as Promise<never>,
  };
}

function dbDatasetId(config: HaConfig): string {
  return config.datasets.find(d => d.kind === "database-checkpoint")!.datasetId;
}

/** Refuse ownership transfer before provisioning records or stopping
 * workloads when this node has no saved HA configuration for the staged
 * activation adapter to act on. A configured node runs the full
 * quiesce -> checkpoint -> grant -> activation flow below. */
export class HaActivationUnavailableError extends Error {
  constructor() {
    super("HA promotion is unavailable until staged data activation is configured on this node");
    this.name = "HaActivationUnavailableError";
  }
}

/** Manual switchover/failback to the configured peer. Elevated admin only. */
export async function runHaSwitchover(kind: "switchover" | "failback") {
  const paths = haPaths();
  if (!haEnabled() || !paths) throw new HaActivationUnavailableError();
  try {
    await lstat(paths.config);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new HaActivationUnavailableError();
    }
    throw error;
  }
  const node = await provisionHaNode();
  const { config, adapter } = await adapterConfig(node);
  // Post-isolation recovery: a previous switchover that failed after
  // isolation is completed (grant re-issued), never restarted from scratch
  // and never un-quarantined.
  const existing = parseClusterState(await node.stateStore.load());
  if (existing.operation &&
      (existing.operation.stage === "isolated" || existing.operation.stage === "checkpointed")) {
    return resumeManualSwitchover({
      ports: sourcePorts(node, config, adapter),
      signal: AbortSignal.timeout(15 * 60_000),
    });
  }
  return runManualSwitchover({
    ports: sourcePorts(node, config, adapter),
    targetNodeId: config.peerNodeId, kind, planDigest: config.planDigest,
    // The scope's previousCheckpointDigest is the TARGET's journal head,
    // which only the target knows (critical after failover/reverse sync);
    // remotePreviousDigest validates it strictly and refuses while the
    // target has a pending checkpoint.
    previousCheckpointDigest: await remotePreviousDigest(node, config),
    datasets: config.datasets, homeioDatabaseDatasetId: dbDatasetId(config),
    signal: AbortSignal.timeout(12 * 60 * 60_000),
  });
}

/** Manual "sync now" ordinary replication to the configured peer. */
export async function runHaSyncNow() {
  const node = await provisionHaNode();
  const { config, adapter } = await adapterConfig(node);
  // Ownership may have changed since the cached disposition (admission,
  // promotion); re-verify against durable state + peer before deciding.
  await refreshHaRuntime().catch(() => undefined);
  if (!haSharedWritesAllowed()) conflict();
  const ports = sourcePorts(node, config, adapter);
  const signal = AbortSignal.timeout(12 * 60 * 60_000);
  // A live scan is not a quiesced snapshot: when file/app datasets are
  // configured, fence managed writers first (quiesce waits for terminal
  // lifecycle states and records tunnel state), capture, then resume
  // exactly what was stopped — on success and on failure. Writers outside
  // Homeio's management remain an operator caveat, as with switchover.
  const needsBarrier = config.datasets.some(d => d.kind !== "database-checkpoint");
  if (needsBarrier) await ports.quiesce(signal);
  try {
    return await runReplication({
      ports,
      targetNodeId: config.peerNodeId, planDigest: config.planDigest,
      previousCheckpointDigest: await remotePreviousDigest(node, config),
      datasets: config.datasets, homeioDatabaseDatasetId: dbDatasetId(config),
      signal,
    });
  } finally {
    if (needsBarrier) await ports.resume(new AbortController().signal);
  }
}

/** Reserve a recipient scope against the local journal: no pending
 * checkpoint, previous digest is exactly the committed head, and the new
 * checkpoint is not the committed one. Idempotent for the same scope. */
async function admitRecipientScope(
  node: HaNode, scope: ReturnType<typeof validateRecipientRequest>,
): Promise<void> {
  const ledger = await localCheckpointLedger(node);
  if (ledger?.pending ||
      scope.previousCheckpointDigest !== (ledger?.committed?.set.digest ?? null) ||
      scope.checkpointId === ledger?.committed?.set.scope.checkpointId) conflict();
  await recipientAdmission(node).reserve(
    scope, ledger?.committed?.set.scope.checkpointId ?? null);
}

/** Validate a recipient-offer request from the configured peer. Standby
 * targets use the shared validator; a quarantined former primary whose
 * handoff committed may also receive reverse replication, under the same
 * peer/plan/scope binding (replicaTargetAllowed fences the role/stage). */
async function recipientOfferScope(
  node: HaNode, config: HaConfig, peer: string, payload: unknown,
): Promise<ReturnType<typeof validateRecipientRequest>> {
  const state = parseClusterState(await node.stateStore.load());
  if (state.role === "standby") {
    return validateRecipientRequest(payload, state, peer, config);
  }
  const scope = checkpointScopeSchema.parse(payload);
  if (!replicaTargetAllowed(state) || !state.membership ||
      state.membership.primaryNodeId !== peer || config.peerNodeId !== peer ||
      scope.sourceNodeId !== peer || scope.targetNodeId !== state.nodeId ||
      scope.clusterId !== state.membership.clusterId ||
      scope.generation !== state.membership.generation ||
      scope.planDigest !== config.planDigest) conflict();
  return scope;
}

function targetPorts(node: HaNode, config: HaConfig, adapter: HaAdapterConfig): TargetPorts {
  return {
    state: statePort(node), audit: node.audit, local: node.identity,
    trust: () => trust(node),
    // Offers arrive via the control handler; the coordinator promotion path
    // only needs the committed digest.
    receiveCheckpoint: async () => conflict(),
    activate: async ({ checkpointDigest, signal }) => {
      const state = parseClusterState(await node.stateStore.load());
      markHaGrantOwnership(state);
      await activateCheckpointAdapter(node, adapter, config.datasets, checkpointDigest, signal);
      await refreshHaRuntime().catch(() => undefined);
    },
    committedCheckpointDigest: async () =>
      (await localCheckpointLedger(node))?.committed?.set.digest ?? null,
  };
}

/** Ownership probe: peer must agree this node is primary at this generation
 * and not itself be primary. Unreachable/mismatch = not verified. */
export function registerHaOwnershipVerifier(): void {
  setHaOwnershipVerifier(async (state) => {
    try {
      const node = await provisionHaNode();
      const { config } = await adapterConfig(node);
      const probe = await probePeerStatus({
        ...operationalContext(node), endpoint: config.peerEndpoint,
        targetNodeId: config.peerNodeId, signal: AbortSignal.timeout(5000),
      });
      return probe.result === "reachable" &&
        probe.status.primaryNodeId === state.nodeId &&
        probe.status.generation === state.membership!.generation &&
        probe.status.role !== "primary";
    } catch { return false; }
  });
}

let controlListener: { close: () => Promise<void> } | null = null;

/** Start the authenticated control listener on this node's configured port.
 * The bind address must be a private LAN/Tailscale address the admin set as
 * this node's endpoint in HOMEIO_HA_LISTEN_HOST; without it, no listener. */
export async function startHaControlListenerService(listenHost: string): Promise<void> {
  if (controlListener) return;
  const node = await provisionHaNode();
  const { config, adapter } = await adapterConfig(node);
  const receive = receiveCheckpointAdapter(node, adapter, config.datasets);
  registerHaOwnershipVerifier();
  controlListener = await startHaControlListener({
    ...operationalContext(node),
    endpoint: { host: listenHost, port: adapter.localEndpoint.port },
    handlerDeadlineMs: 12 * 60 * 60_000,
    // Recipient offers are served on both transports: the dedicated
    // recipient-offer path (recipientAdmission option) and the control
    // channel ("recipient-offer" message). Both enforce the same plan,
    // journal-head, and durable reservation checks before issuing.
    recipientAdmission: {
      admitScope: async (scope) => {
        if (scope.planDigest !== config.planDigest) return false;
        try {
          await admitRecipientScope(node, scope);
          return true;
        } catch (error) {
          if (error instanceof ClusterStateError) return false;
          throw error;
        }
      },
      issue: (scope) => durableRecipientOffer(operationalContext(node), node.paths.recipient, scope),
    },
    handler: async (message: HaControlMessage, peer, signal) => {
      if (message.kind === "recipient-offer") {
        const scope = await recipientOfferScope(node, config, peer, message.payload);
        await admitRecipientScope(node, scope);
        return durableRecipientOffer(operationalContext(node), node.paths.recipient, scope);
      }
      if (message.kind === "checkpoint-offer") {
        const payload = message.payload as { receipt: never; offers: never };
        const reservation = await recipientAdmission(node).load();
        const scope = checkpointScopeSchema.parse((payload.receipt as { payload?: { set?: { scope?: unknown } } })?.payload?.set?.scope);
        if (!reservation || JSON.stringify(scope) !== JSON.stringify(reservation)) conflict();
        const result = await receive({ receipt: payload.receipt, offers: payload.offers, signal });
        // Reverse replication to a quarantined former primary reconciles it
        // to standby once the checkpoint is verified + committed locally.
        const current = parseClusterState(await node.stateStore.load());
        if (current.role === "quarantined" && current.operation?.stage === "committed") {
          const { reconcileSource } = await import("./coordinator");
          await reconcileSource({
            ports: { state: statePort(node), audit: node.audit },
            reverseCheckpointDigest: result.setDigest,
            reverseCheckpointSourceNodeId: message.fromNodeId,
          });
        }
        return { setDigest: result.setDigest };
      }
      if (message.kind === "handoff-grant") {
        // Promotion is recorded only through the coordinator, which
        // activates the committed checkpoint (staged DB swap, file
        // publish, ingress, workloads) before the signed acknowledgment
        // is returned; activation failure leaves this node
        // primary-but-not-serving, never auto-handed-back.
        return acceptSwitchover({
          ports: targetPorts(node, config, adapter),
          grant: message.payload as never, signal,
        });
      }
      if (message.kind === "checkpoint-status") {
        return localCheckpointStatus(node);
      }
      return conflict();
    },
  });
}

/** Live local capabilities for preflight. Docker API version from the
 * engine socket (fail closed if unreachable) unless explicitly overridden. */
export async function haCapabilities() {
  let dockerApi = serverEnv.HOMEIO_HA_DOCKER_API;
  if (!dockerApi) {
    const { dockerCall } = await import("@/lib/server/modules/docker/engine");
    const response = await dockerCall("/version", { timeoutMs: 5000 });
    if (response.statusCode >= 400) conflict();
    dockerApi = String((JSON.parse(response.body) as { ApiVersion?: unknown }).ApiVersion ?? "");
    if (!/^\d{1,3}\.\d{1,3}$/.test(dockerApi)) conflict();
  }
  const catalog = await inspectHaDatabase(pgPool);
  return localCapabilities({
    homeioVersion: packageJson.version,
    databaseSchema: catalog.digest.slice(0, 32),
    dockerApi,
  });
}

/** Collect this node's fresh preflight measurement (source on the primary,
 * target on a joining/standby node) from the saved config. The admin
 * carries the JSON to the other node; nothing is trusted from the peer. */
export async function collectHaPreflight() {
  const node = await provisionHaNode();
  const { config } = await adapterConfig(node);
  const state = parseClusterState(await node.stateStore.load());
  const capabilities = await haCapabilities();
  const measuredAt = Date.now();
  if (state.role === "primary") {
    return { kind: "source" as const, measuredAt,
      preflight: await collectSourcePreflight({
        state, config, capabilities, signal: AbortSignal.timeout(10 * 60_000),
        databaseBytes: Number((await pgPool.query(
          "SELECT pg_database_size(current_database()) AS bytes")).rows[0]?.bytes ?? 0),
      }) };
  }
  return { kind: "target" as const, measuredAt,
    preflight: await collectTargetPreflight({
      nodeId: state.nodeId, config, capabilities,
      hasConflictingWorkloads: false,
    }) };
}

/** Assemble + assess evidence from both nodes' measurements. Approval
 * itself happens in approveHaPeer / acceptHaAdmission, which re-verify. */
export function buildHaEvidence(input: {
  source: unknown; target: unknown; invitationId: string; generation: number;
  sourceMeasuredAt: number; targetMeasuredAt: number;
}) {
  return buildPreflightEvidence(input as never);
}

/** Build + save a standard two-dataset config (database + files) from the
 * simple operator form; digests are computed here, never typed by hand.
 * planDigest comes from the approved preflight evidence and must match on
 * both nodes. Advanced layouts can still PUT a full config. */
export async function buildAndSaveHaConfig(input: {
  peerEndpoint: unknown; localEndpoint: unknown; peerNodeId: string;
  filesRoot: string; stagingRoot: string; planDigest: string;
  replicationIntervalMinutes?: number | null;
  photoEmbeddingDimensions?: { face?: number; clip?: number };
}): Promise<HaConfig> {
  const { createHash } = await import("node:crypto");
  const { access } = await import("node:fs/promises");
  await access(input.filesRoot).catch(() => conflict());
  await ensurePrivateDirectory(`${input.stagingRoot}/homeio-db`);
  await ensurePrivateDirectory(`${input.stagingRoot}/files`);
  const layoutDigest = createHash("sha256").update(JSON.stringify([
    "homeio-ha-layout-v1", input.planDigest, input.filesRoot, input.stagingRoot,
  ])).digest("hex");
  return saveHaConfig({
    version: 1,
    peerEndpoint: input.peerEndpoint,
    localEndpoint: input.localEndpoint,
    peerNodeId: input.peerNodeId,
    datasets: [
      { datasetId: "homeio-db", kind: "database-checkpoint",
        consistency: "logical-dump", maxSpoolBytes: 256 * 1024 * 1024 },
      { datasetId: "files", kind: "files",
        consistency: "quiesced", maxSpoolBytes: 256 * 1024 * 1024 },
    ],
    sourceRoots: { files: input.filesRoot },
    stagingRoots: {
      "homeio-db": `${input.stagingRoot}/homeio-db`,
      files: `${input.stagingRoot}/files`,
    },
    planDigest: input.planDigest,
    layoutDigest,
    maxBundleBytes: 8 * 1024 * 1024 * 1024,
    replicationIntervalMinutes: input.replicationIntervalMinutes ?? null,
    ...(input.photoEmbeddingDimensions
      ? { photoEmbeddingDimensions: input.photoEmbeddingDimensions } : {}),
    automaticFailover: false,
  });
}

/** Discard a pending (uncommitted) checkpoint journal entry. Elevated
 * operator recovery; committed history and staged bytes are untouched. */
export async function discardHaPendingCheckpoint(): Promise<void> {
  const node = await provisionHaNode();
  const state = parseClusterState(await node.stateStore.load());
  if (!state.membership) conflict();
  const journal = new ReplicaCheckpointJournal(node.paths.journal, {
    clusterId: state.membership.clusterId, targetNodeId: state.nodeId,
  });
  const ledger = await journal.load();
  if (!ledger.pending) conflict();
  await journal.discardPending(ledger.revision, ledger.pending.set.digest);
  await node.audit.append({ code: "recovery", result: "succeeded",
    generation: state.membership.generation });
}
