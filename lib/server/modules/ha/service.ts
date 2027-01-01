import "server-only";

import type { HaAuditLog, HaEnrollmentStatus } from "@/lib/shared/contracts/ha";

import { serverEnv } from "@/lib/server/env";
import { logServerAction } from "@/lib/server/logging/logger";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import packageJson from "@/package.json";
import { join, resolve } from "node:path";
import { lstat, mkdir } from "node:fs/promises";
import { DOCKER_SOCKET_MESSAGE, HaActionError } from "./action-error";
import { collectHardwareCheck } from "./hardware-check";
import {
  defaultRouteInterface, localAddresses, resolveOwnHost,
} from "./discovery";
import { completePrimaryAdmission } from "./primary-admission";
import { auditReasonFor, HaAuditStore } from "./audit";
import { startBootstrapListener } from "./bootstrap-transport";
import { EnrollmentMarkerStore, markerForState } from "./enrollment-marker";
import { decodeJoinCode, encodeJoinCode } from "./join-code";
import { JoinIntentStore } from "./join-intent";
import { inspectPeerCertificate, NodeIdentityStore, type NodeIdentity } from "./node-identity";
import { PairingStore, type PairingScope } from "./pairing";
import { assertLocalPrivateEndpoint, parsePrivateEndpoint, type PrivateEndpoint } from "./private-endpoint";
import { pgPool } from "@/lib/server/db/postgres";
import {
  beginHaStateTransition, getHaStatus, haEnabled, haPaths, haSharedWritesAllowed,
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
import {
  HaConfigStore, isValidReplicationIntervalMinutes, loadReconciledHaConfig,
  parseHaConfig, resolveReplicationIntervalMinutes, type HaConfig,
} from "./config";
import {
  acceptSwitchover, getReplicationScheduleState, resumeManualSwitchover,
  runManualSwitchover, runReplication, startReplicationScheduler,
  stopReplicationScheduler, type SourcePorts, type TargetPorts,
} from "./coordinator";
import { sendHaControlMessage, startHaControlListener, type HaControlMessage } from "./control-transport";
import { ReplicaCheckpointJournal } from "./checkpoint-journal";
import { recoverStalePendingCheckpoint } from "./checkpoint-recovery";
import {
  beginActiveReceive, beginCopyProgress, datasetLabel, endActiveReceive,
  finishCopyProgress, getCopyProgress, updateCopyProgress,
} from "./progress";
import { plainHaError } from "./plain-error";
import type { HaCopyProgress } from "@/lib/shared/contracts/ha";
import { checkpointScopeSchema } from "./replica-manifest";
import { RecipientAdmissionStore, validateRecipientRequest } from "./recipient-admission";
import { durableRecipientOffer } from "./secret-envelope";
import { completeStandbyAdmission } from "./standby-admission";
import {
  HaSetupRejectedError, sendHaSetupMessage, startHaSetupListener, type HaSetupMessage,
} from "./setup-transport";
import {
  planDefaultHaDatasets, reconcileHaConfigDatasets, type HaDatasetRoots,
} from "./dataset-plan";
import {
  resolveStoreAppDataRoot, resolveStoreStacksRoot,
} from "@/lib/server/storage/data-root";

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

function conflict(reason?: string, detail?: string): never {
  throw new ClusterStateError("conflict", reason, detail);
}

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

/** This computer's own non-loopback addresses: the pinned
 * HOMEIO_HA_LISTEN_HOST plus every private interface address. A join
 * aimed at any of these is aimed at itself, never at the main computer.
 * Loopback is exempt: same-host labs/tests legitimately join over it. */
export function ownHaHosts(): Set<string> {
  const hosts = new Set(localAddresses().map(a => a.host));
  const envHost = serverEnv.HOMEIO_HA_LISTEN_HOST?.trim();
  if (envHost && !envHost.startsWith("127.") && envHost !== "::1") hosts.add(envHost);
  return hosts;
}

function isOwnHaHost(host: string): boolean {
  if (host.startsWith("127.") || host === "::1") return false;
  return ownHaHosts().has(host);
}

/** Issue a single-use join code (<=10 min) and open the bounded private
 * bootstrap listener for exactly that invitation. The code is a secret:
 * return it only to the authenticated admin response, never log it. */
export async function issueHaJoinCode(endpointInput: unknown): Promise<{
  code: string; expiresAt: number; invitationId: string;
}> {
  let endpoint: PrivateEndpoint;
  try {
    endpoint = parsePrivateEndpoint(endpointInput);
  } catch {
    throw new HaActionError("This computer's backup-computer address cannot be used.", [
      { field: "host", message: "Enter this computer's own private LAN/Tailscale IP address, so the backup computer can reach it." },
    ]);
  }
  // When HOMEIO_HA_LISTEN_HOST is pinned, it is this computer's address
  // exactly: a join code carrying any other address (for example the
  // backup computer's IP, pre-filled by mistake) sends the claim to the
  // wrong computer. Refuse here instead of issuing a broken code.
  const pinnedHost = serverEnv.HOMEIO_HA_LISTEN_HOST?.trim();
  if (pinnedHost && endpoint.host !== pinnedHost) {
    throw new HaActionError(
      `That is not this computer's address. This computer's backup-computer address is set to ${pinnedHost}, ` +
      "so the join code must carry that address for the backup computer to reach it.",
      [{ field: "host", message: `Use this computer's own address, ${pinnedHost}.` }],
      409,
    );
  }
  try {
    endpoint = assertLocalPrivateEndpoint(endpoint);
  } catch {
    throw new HaActionError(
      `This computer does not own the address ${endpoint.host}, so the backup computer ` +
      "could not reach it there. Enter this computer's own private LAN/Tailscale IP address.",
      [{ field: "host", message: "Enter this computer's own private LAN/Tailscale IP address, so the backup computer can reach it." }],
      409,
    );
  }
  const node = await provisionHaNode();
  const state = parseClusterState(await node.stateStore.load());
  if (state.role !== "primary") {
    throw new HaActionError(
      state.role === "standalone"
        ? "Make this the main computer first, then create a join code. Or join the main computer with its IP address and code."
        : "Join codes are made on the main computer only. Open Backup computer settings on the main computer to get a code for this computer.",
      [], 409,
    );
  }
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
export async function claimHaJoinCode(
  code: unknown, options: { autoSetup?: boolean; peerHost?: string } = {},
): Promise<{ status: "claimed" }> {
  const peerHost = options.peerHost?.trim() || undefined;
  if (peerHost) {
    try { parsePrivateEndpoint({ host: peerHost, port: 47821 }); }
    catch {
      throw new HaActionError("That IP address cannot be used for the backup computer.", [
        { field: "peerHost", message: "Enter the main computer's private LAN or Tailscale IP address (for example 192.168.1.10), not a public IP address or hostname." },
      ]);
    }
  }
  // Joining this computer's own address can never work: the claim would
  // knock on this computer (or nothing) instead of the main computer.
  // Check the typed address, and the address inside the code when no
  // address was typed, before anything is recorded.
  let targetHost = peerHost;
  if (!targetHost) {
    try { targetHost = decodeJoinCode(code).endpoint.host; } catch { /* plain code error below */ }
  }
  if (targetHost && isOwnHaHost(targetHost)) {
    throw new HaActionError(
      `That is this computer's own address (${targetHost}), so joining cannot work. ` +
      "Enter the main computer's IP address instead — the address shown on the main " +
      "computer in step 1 where the join code was made — then join again. Nothing was changed.",
      [{ field: "peerHost", message: "Enter the main computer's IP address, not this computer's own address." }],
      409,
    );
  }
  const node = await provisionHaNode();
  const state = parseClusterState(await node.stateStore.load());
  if (state.role !== "standalone" || state.membership) {
    throw new HaActionError(
      "This computer is already paired, so it cannot join another pair. " +
      "If Join was pressed by accident on both computers, keep one as the main computer, " +
      "use Leave / reset on this computer, then join with the main computer's IP address and code.",
      [], 409,
    );
  }
  const hardware = await getHaHardwareCheck();
  if (!hardware.ok) {
    const failed = hardware.items.filter(item => !item.ok);
    throw new HaActionError(
      "This computer is too weak to be the backup computer, so joining is blocked before anything changes: " +
      failed.map(item => `${item.label} needs ${item.required} (this machine: ${item.actual})`).join("; ") +
      ". Fix these first, then join again.",
      failed.map(item => ({ field: item.id, message: item.fix ?? item.label })),
      409,
    );
  }
  const autoSetup = options.autoSetup === true;
  if (autoSetup && !serverEnv.HOMEIO_HA_LISTEN_HOST) {
    throw new HaActionError(
      "Automatic setup needs this computer's backup-computer address (HOMEIO_HA_LISTEN_HOST) set to its LAN/Tailscale IP address. " +
      "Set it and restart once, or uncheck automatic setup to join manually.",
      [], 409,
    );
  }
  const setup = serverEnv.HOMEIO_HA_LISTEN_HOST
    ? { endpoint: { host: serverEnv.HOMEIO_HA_LISTEN_HOST, port: serverEnv.HOMEIO_HA_LISTEN_PORT }, autoSetup }
    : undefined;
  try {
    if (await node.joinIntent.alreadyClaimed(code, node.identity, state)) return { status: "claimed" };
    try {
      await node.joinIntent.prepare(code, node.identity, state, peerHost);
    } catch (error) {
      if (error instanceof ClusterStateError && error.code === "invalid") {
        throw new HaActionError(
          "That join code is incomplete, expired, or not a Homeio join code. On the main computer, tap Copy join code. Paste the whole code here within 10 minutes, then join again.",
          [{ field: "code", message: "Paste the complete code copied from the main computer." }], 409,
        );
      }
      throw error;
    }
    try {
      await node.joinIntent.claim(code, node.identity, state, setup, peerHost);
    } catch (error) {
      const reason = error instanceof Error && "code" in error
        ? String((error as { code?: unknown }).code)
        : "";
      await node.audit.append({
        code: "pairing", result: "failed",
        reason: reason === "unreachable" ? "unreachable"
          : reason === "outcome-unknown" ? "timeout" : "identity",
      }).catch(() => undefined);
      throw error;
    }
    if (autoSetup) await ensureHaSetupListener().catch((e) => { console.error("[backup computer] setup connection failed:", e); });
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
      return intent
        ? { status: intent.status, autoSetup: intent.autoSetup === true }
        : { status: "none" };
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
  if (state.role !== "primary") {
    // The pending-peer record lives on the primary only. On the joining
    // node this is a waiting state, not a failure — say so plainly
    // instead of surfacing a generic state conflict.
    const intent = await node.joinIntent.load().catch(() => null);
    throw new HaActionError(
      intent?.status === "claimed"
        ? "This check runs on the main computer only. This computer has joined and is waiting for approval. Nothing is wrong here. Open Backup computer settings on the main computer, step 2, and approve there."
        : intent?.status === "claiming"
          ? "This check runs on the main computer only. Joining is not confirmed yet. Check the waiting computer on the main computer, step 2. Do not reset either computer."
          : state.role === "standby"
            ? "This check runs on the main computer only. This computer is already the approved backup computer, so there is no waiting computer to check here."
            : "This check runs on the main computer only. This computer has not joined yet. Make it the main computer, or join with the main computer's IP address and join code in step 1. Then check on the main computer.",
      [], 409,
    );
  }
  let pending;
  try {
    pending = await node.pairing.pending(pairingScope(node, state));
  } catch (error) {
    if (error instanceof ClusterStateError) {
      throw new HaActionError(
        "This check cannot run while switching is in progress or the joining record does not match. Refresh, wait for switching to finish, then check again. Do not reset either computer.",
        [], 409,
      );
    }
    throw error;
  }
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

/** The folders copied to the backup computer, from this computer's own
 * settings: files, app stacks (compose files) and app data. */
export function defaultHaDatasetRoots(filesRoot?: string): HaDatasetRoots {
  return {
    filesRoot: resolve(filesRoot ?? serverEnv.FILES_ROOT),
    stacksRoot: resolveStoreStacksRoot(),
    appDataRoot: resolveStoreAppDataRoot(),
  };
}

async function ensureDatasetFolders(config: HaConfig): Promise<void> {
  for (const root of [...Object.values(config.sourceRoots), ...Object.values(config.stagingRoots)]) {
    await mkdir(root, { recursive: true }).catch(() => {
      throw new HaActionError(
        `Homeio could not create or open the folder ${root}, which it needs to copy ` +
        "apps and files to the backup computer. Check the folder exists and belongs " +
        "to Homeio, then try again.",
        [], 409,
      );
    });
  }
}

export async function loadHaConfigReconciled(
  configDirectory: string,
): Promise<HaConfig | null> {
  return loadReconciledHaConfig(
    new HaConfigStore(configDirectory), defaultHaDatasetRoots(),
  );
}

async function adapterConfig(node: HaNode): Promise<{ config: HaConfig; adapter: HaAdapterConfig }> {
  const config = await loadHaConfigReconciled(node.paths.config);
  if (!config) conflict("config-missing");
  const localEndpoint = config.localEndpoint ?? (serverEnv.HOMEIO_HA_LISTEN_HOST
    ? { host: serverEnv.HOMEIO_HA_LISTEN_HOST, port: config.peerEndpoint.port }
    : null);
  if (!localEndpoint) conflict("local-endpoint-missing");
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

/**
 * Read the bounded, sanitized audit ring for the Logs view. Read-only: a
 * status/log poll never provisions a node. The audit store's strict schema
 * guarantees entries carry only enum/number/uuid fields (no secrets, join
 * codes, paths or free-form errors); fields are still whitelisted here so
 * the API contract cannot widen by accident.
 */
export async function getHaAuditLog(): Promise<HaAuditLog> {
  const paths = haPaths();
  if (!haEnabled() || !paths) return { enabled: false, events: [], lost: 0 };
  // Display-only snapshot reads: records are replaced by atomic rename, so
  // the log poll never takes the exclusive record lock and cannot fail
  // "busy" behind a writer or another reader. A busy record (should one
  // still surface) degrades to an empty log with a notice, never an error.
  const busyNotice = {
    enabled: true, events: [], lost: 0,
    notice: "The activity log is busy right now. Nothing is wrong — refresh in a few seconds.",
  } satisfies HaAuditLog;
  let state: ClusterState;
  try {
    state = await new ClusterStateStore(paths.state).loadSnapshot();
  } catch (error) {
    if (error instanceof ClusterStateError && error.code === "missing") {
      return { enabled: true, events: [], lost: 0 };
    }
    if (error instanceof ClusterStateError && error.code === "busy") return busyNotice;
    throw error;
  }
  const tail = await new HaAuditStore(paths.audit, state.nodeId).tailSnapshot(0, 128)
    .catch((error) => {
      if (error instanceof ClusterStateError && error.code === "missing") return null;
      if (error instanceof ClusterStateError && error.code === "busy") return "busy" as const;
      throw error;
    });
  if (tail === "busy") return busyNotice;
  if (!tail) return { enabled: true, events: [], lost: 0 };
  const events = tail.events.map((event) => ({
    sequence: event.sequence,
    timestampMs: event.timestampMs,
    code: event.code,
    result: event.result,
    ...(event.reason ? { reason: event.reason } : {}),
    ...(event.peerId ? { peerId: event.peerId } : {}),
    ...(event.operationId ? { operationId: event.operationId } : {}),
    ...(event.generation ? { generation: event.generation } : {}),
    ...(event.bytes !== undefined ? { bytes: event.bytes } : {}),
    ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {}),
  })).reverse();
  return { enabled: true, events, lost: tail.lost };
}

/** Last finished copy time from the bounded activity log (either
 * direction), or null when no copy has finished on this computer yet. */
export async function getHaLastCopyAtMs(): Promise<number | null> {
  const log = await getHaAuditLog().catch(() => null);
  const event = log?.events.find(e => e.code === "replication" && e.result === "succeeded");
  return event?.timestampMs ?? null;
}

export async function getHaConfig(): Promise<HaConfig | null> {
  const paths = haPaths();
  if (!haEnabled() || !paths) return null;
  return loadHaConfigReconciled(paths.config);
}


/** Start/refresh the automatic-copy timer from saved setup. Interval
 * changes apply immediately; Off stops the timer. The timer only copies
 * while this computer is the verified main computer. */
export async function ensureHaReplicationScheduler(
  knownConfig?: HaConfig | null,
): Promise<{ replicationIntervalMinutes: number | null; nextCopyAtMs: number | null }> {
  const config = knownConfig ?? await getHaConfig().catch(() => null);
  const interval = config?.replicationIntervalMinutes ?? null;
  if (!config || interval === null) {
    stopReplicationScheduler();
    return { replicationIntervalMinutes: interval, nextCopyAtMs: null };
  }
  const existing = getReplicationScheduleState();
  if (!existing || existing.intervalMinutes !== interval) {
    startReplicationScheduler({
      intervalMinutes: interval,
      isPrimary: async () => (await getHaStatus()).sharedWrites,
      run: async () => { await runHaSyncNow(); },
      onError: (error) => logHaOperation("settings.ha.sync", "error",
        `Automatic copying stopped [reason: ${operationFailureReason(error)}]: ` +
        `${error instanceof Error ? error.message : "unknown error"}.`,
        { reason: operationFailureReason(error) }),
    });
  }
  return {
    replicationIntervalMinutes: interval,
    nextCopyAtMs: getReplicationScheduleState()?.nextTickAtMs ?? null,
  };
}

async function localReplicationSchedule(role: string) {
  const schedule = await ensureHaReplicationScheduler().catch(() => ({
    replicationIntervalMinutes: null, nextCopyAtMs: null,
  }));
  return {
    replicationIntervalMinutes: schedule.replicationIntervalMinutes,
    // Only the main computer's timer actually copies; a backup timer
    // ticking does nothing, so never present it as the next copy.
    nextCopyAtMs: role === "primary" ? schedule.nextCopyAtMs : null,
  };
}

let peerScheduleCache: {
  atMs: number;
  schedule: { replicationIntervalMinutes: number | null; nextCopyAtMs: number | null } | null;
} | null = null;

/** Interval + real next copy time for the Backup computer page. On the
 * backup computer the next copy is the main computer's timer, asked over
 * the authenticated pair connection (cached briefly); if the main
 * computer cannot be asked, nextCopyAtMs is null rather than a guess. */
export async function getHaReplicationSchedule(): Promise<{
  replicationIntervalMinutes: number | null; nextCopyAtMs: number | null;
}> {
  const config = await getHaConfig().catch(() => null);
  if (!config) return { replicationIntervalMinutes: null, nextCopyAtMs: null };
  const status = await getHaStatus().catch(() => null);
  if (!status || status.role === "primary" || status.members.length < 2) {
    return localReplicationSchedule(status?.role ?? "unknown");
  }
  if (peerScheduleCache && Date.now() - peerScheduleCache.atMs < 10_000) {
    return peerScheduleCache.schedule ?? {
      replicationIntervalMinutes: config.replicationIntervalMinutes,
      nextCopyAtMs: null,
    };
  }
  let schedule: { replicationIntervalMinutes: number | null; nextCopyAtMs: number | null } | null = null;
  try {
    const node = await provisionHaNode();
    const { config: fresh } = await adapterConfig(node);
    const result = await sendHaControlMessage({
      ...operationalContext(node), endpoint: fresh.peerEndpoint,
      targetNodeId: fresh.peerNodeId, kind: "checkpoint-status", payload: {},
      signal: AbortSignal.timeout(5_000),
    });
    const parsed = z.looseObject({
      schedule: z.looseObject({
        replicationIntervalMinutes: z.number().int().min(1).max(60).nullable(),
        nextCopyAtMs: z.number().nullable(),
      }).optional(),
    }).safeParse(result);
    if (parsed.success && parsed.data.schedule) schedule = parsed.data.schedule;
  } catch { schedule = null; }
  peerScheduleCache = { atMs: Date.now(), schedule };
  return schedule ?? {
    replicationIntervalMinutes: config.replicationIntervalMinutes,
    nextCopyAtMs: null,
  };
}

/** Save a new automatic-copy interval on this computer and the paired
 * computer (so the same cadence continues after a switch), applying it
 * immediately on both. Plain exact error when the other computer cannot
 * be updated; this computer's saved value is still reported honestly. */
export async function setHaReplicationInterval(value: unknown): Promise<{
  replicationIntervalMinutes: number | null; nextCopyAtMs: number | null;
  message: string;
}> {
  if (!isValidReplicationIntervalMinutes(value)) {
    throw new HaActionError("Some backup-computer settings need fixing.", [
      { field: "replicationIntervalMinutes",
        message: "Enter a whole number from 1 to 60 minutes, or choose Off." },
    ]);
  }
  const node = await provisionHaNode();
  const { config } = await adapterConfig(node);
  const saved = await new HaConfigStore(node.paths.config).save({
    ...config, replicationIntervalMinutes: value, replicationIntervalVersion: 1,
  });
  const schedule = await ensureHaReplicationScheduler(saved);
  peerScheduleCache = null;
  const state = parseClusterState(await node.stateStore.load());
  if (state.membership && state.membership.members.length >= 2) {
    try {
      await sendHaControlMessage({
        ...operationalContext(node), endpoint: saved.peerEndpoint,
        targetNodeId: saved.peerNodeId, kind: "replication-interval",
        payload: { replicationIntervalMinutes: value },
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      throw new HaActionError(
        `Automatic copying was saved on this computer (${value === null ? "Off" : `every ${value} minute${value === 1 ? "" : "s"}`}), ` +
        `but the other computer could not be updated: ${plainHaError(error, "Updating the other computer").message} ` +
        "Check the other computer is on and reachable, then save the interval again so both computers match.",
        [], 409,
      );
    }
  }
  const status = await getHaStatus().catch(() => null);
  return {
    replicationIntervalMinutes: value,
    nextCopyAtMs: status?.role === "primary" ? schedule.nextCopyAtMs : null,
    message: value === null
      ? "Automatic copying is Off. Use Copy latest data now when you want a copy."
      : `Automatic copying saved: every ${value} minute${value === 1 ? "" : "s"} on both computers.`,
  };
}

/** Backup-side "Copy latest data now": ask the main computer, over the
 * authenticated pair connection, to start its normal copy to this
 * computer. The main computer still owns and safety-checks the copy;
 * switching is never requested or started from here. Live progress shows
 * on both computers; an exact failure on the main computer is mirrored
 * into this computer's progress card. */
export async function requestHaCopyFromBackup(): Promise<{
  accepted: true; alreadyCopying: boolean; message: string;
  progress: HaCopyProgress;
}> {
  const node = await provisionHaNode();
  const { config } = await adapterConfig(node);
  const state = parseClusterState(await node.stateStore.load());
  if (!state.membership || state.membership.primaryNodeId !== config.peerNodeId ||
      (state.role !== "standby" && state.role !== "quarantined")) {
    conflict("copy-request-not-backup",
      `role=${state.role} primaryIsPeer=${state.membership?.primaryNodeId === config.peerNodeId}`);
  }
  if (getCopyProgress().active) {
    return {
      accepted: true, alreadyCopying: true,
      message: "Already copying the latest data. Showing live progress below.",
      progress: getCopyProgress(),
    };
  }
  beginCopyProgress("receiving");
  updateCopyProgress({
    stage: "preparing", currentLabel: "asking the main computer to copy",
  });
  try {
    const result = await sendHaControlMessage({
      ...operationalContext(node), endpoint: config.peerEndpoint,
      targetNodeId: config.peerNodeId, kind: "copy-request", payload: {},
      signal: AbortSignal.timeout(30_000),
    });
    const parsed = z.looseObject({
      accepted: z.literal(true),
      alreadyCopying: z.boolean(),
      message: z.string().max(300),
    }).safeParse(result);
    if (!parsed.success) conflict("peer-rejected", "copy-request answer could not be verified");
    updateCopyProgress({
      stage: "preparing", currentLabel: "waiting for the main computer",
    });
    logHaOperation("settings.ha.sync", "success",
      "Copy requested from the backup computer; the main computer accepted and is copying the latest data here.");
    return { ...parsed.data, progress: getCopyProgress() };
  } catch (error) {
    finishCopyProgress(false,
      `${plainHaError(error, "Asking the main computer to copy").message} Nothing was copied.`);
    logHaOperation("settings.ha.sync", "error",
      `Copy request from the backup computer stopped [reason: ${operationFailureReason(error)}]: ` +
      `${error instanceof Error ? error.message : "unknown error"}.`,
      { reason: operationFailureReason(error) });
    throw error;
  }
}

export async function saveHaConfig(input: unknown): Promise<HaConfig> {
  const node = await provisionHaNode();
  const parsedInput = parseHaConfig(input);
  if (!isValidReplicationIntervalMinutes(parsedInput.replicationIntervalMinutes)) {
    throw new HaActionError("Some backup-computer settings need fixing.", [
      { field: "replicationIntervalMinutes",
        message: "Enter a whole number from 1 to 60 minutes, or choose Off." },
    ]);
  }
  const parsed = { ...parsedInput, replicationIntervalVersion: 1 as const };
  const state = parseClusterState(await node.stateStore.load());
  if (parsed.peerNodeId === state.nodeId) {
    throw new HaActionError("A computer cannot pair with itself.", [
      { field: "peerNodeId", message: "That is this computer's own ID. Enter the other computer's ID." },
    ]);
  }
  if (!state.membership?.members.includes(parsed.peerNodeId)) {
    // Pre-admission: peer must be the pending claimant (primary side) or
    // the primary named in our join intent (standby side).
    const pending = state.role === "primary"
      ? await node.pairing.pending(pairingScope(node, state)).catch(() => null) : null;
    const intent = await node.joinIntent.load().catch(() => null);
    if (pending?.nodeId !== parsed.peerNodeId && intent?.primaryNodeId !== parsed.peerNodeId) {
      throw new HaActionError("That computer is not part of this pair yet.", [
        { field: "peerNodeId", message: "That ID does not match the waiting computer or the computer this one joined. Join the computers first with an IP address and join code, then save." },
      ], 409);
    }
  }
  // Even an expert-saved setup always copies the app stacks and app data
  // folders; add them now so both computers converge on the same set.
  const reconciled = reconcileHaConfigDatasets(parsed, defaultHaDatasetRoots());
  const toSave = reconciled?.config ?? parsed;
  if (reconciled) await ensureDatasetFolders(toSave);
  const saved = await new HaConfigStore(node.paths.config).save(toSave);
  await node.audit.append({ code: "membership", result: "succeeded",
    peerId: parsed.peerNodeId, generation: state.membership?.generation });
  // Eliminate the restart: (re)start the control listener with the fresh
  // config immediately. Failure is reported to the caller via
  // haListenerStatusAfterConfigSave so the UI can show restart guidance.
  await restartHaControlListenerAfterConfigSave().catch(() => undefined);
  await ensureHaReplicationScheduler(saved).catch(() => undefined);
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
  if (!state.membership) conflict("peer-not-member", `role=${state.role}`);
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
async function localCheckpointStatus(
  node: HaNode,
  options: { peerNodeId?: string; recoverStalePending?: boolean } = {},
): Promise<{
  committedCheckpointDigest: string | null; pending: boolean;
  progress: HaCopyProgress; recoveredDetail?: string;
  schedule: { replicationIntervalMinutes: number | null; nextCopyAtMs: number | null };
}> {
  const state = parseClusterState(await node.stateStore.load());
  let recoveredDetail: string | undefined;
  if (options.recoverStalePending && options.peerNodeId && state.membership) {
    // The owner (main computer) is starting a fresh Copy and holds its
    // copy lock, so any unfinished copy here from that owner is stale:
    // clear it automatically instead of blocking every retry forever.
    // A receive running here still blocks (see checkpoint-recovery).
    const journal = new ReplicaCheckpointJournal(node.paths.journal, {
      clusterId: state.membership.clusterId, targetNodeId: state.nodeId,
    });
    const recovery = await recoverStalePendingCheckpoint({
      journal, reservation: recipientAdmission(node),
      ownerNodeId: options.peerNodeId,
      generation: state.membership.generation,
      ownerFreshCopy: true,
    });
    if (recovery.recovered) {
      recoveredDetail = recovery.detail;
      logHaOperation("settings.ha.sync", "success",
        `Cleared an unfinished copy automatically before copying: ${recovery.detail}.`,
        { recovered: recovery.discardedCheckpointId?.slice(0, 8) ?? "" });
      await node.audit.append({
        code: "recovery", result: "succeeded", peerId: options.peerNodeId,
        generation: state.membership.generation,
      }).catch(() => undefined);
    } else if (recovery.pending) {
      recoveredDetail = recovery.detail;
    }
  }
  const ledger = await localCheckpointLedger(node);
  const reservation = await recipientAdmission(node).load();
  return {
    committedCheckpointDigest: ledger?.committed?.set.digest ?? null,
    pending: Boolean(ledger?.pending || (reservation && reservation.checkpointId !== ledger?.committed?.set.scope.checkpointId)),
    progress: getCopyProgress(),
    schedule: await localReplicationSchedule(state.role),
    ...(recoveredDetail ? { recoveredDetail } : {}),
  };
}

/** Outbound history is owned by the receiving node, not our inbound journal. */
const peerProgressSchema = z.looseObject({
  active: z.boolean(),
  stage: z.enum(["preparing", "copying", "checking", "done", "failed", "idle"]),
  direction: z.enum(["sending", "receiving"]).nullable(),
  percent: z.number().nullable(),
  bytesTransferred: z.number().nonnegative(),
  bytesTotal: z.number().nonnegative().nullable(),
  filesTransferred: z.number().nonnegative().nullable(),
  filesTotal: z.number().nonnegative().nullable(),
  speedBytesPerSecond: z.number().nonnegative().nullable(),
  etaSeconds: z.number().nonnegative().nullable(),
  currentLabel: z.string().max(200).nullable(),
  startedAtMs: z.number().nullable(),
  updatedAtMs: z.number(),
  // Plain error messages can be long; a long progress message must
  // never make the whole checkpoint status unverifiable.
  message: z.string().max(2000).nullable(),
});
export function parsePeerCheckpointStatus(value: unknown): string | null {
  const status = z.looseObject({
    committedCheckpointDigest: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
    pending: z.boolean(),
    // Progress is display-only: if it ever fails to parse, the digest
    // and pending state still decide safety, never the progress shape.
    progress: peerProgressSchema.optional().catch(undefined),
    recoveredDetail: z.string().max(1000).optional(),
  }).safeParse(value);
  if (!status.success) conflict("peer-checkpoint-status-invalid");
  if (status.data.pending) {
    conflict("peer-checkpoint-pending", status.data.recoveredDetail);
  }
  return status.data.committedCheckpointDigest;
}
export function peerProgressFromStatus(value: unknown): HaCopyProgress | null {
  const status = z.looseObject({ progress: peerProgressSchema.optional() })
    .safeParse(value);
  return status.success ? status.data.progress ?? null : null;
}

async function remotePreviousDigest(
  node: HaNode, config: HaConfig, recoverStalePending = false,
): Promise<string | null> {
  return parsePeerCheckpointStatus(await sendHaControlMessage({
    ...operationalContext(node), endpoint: config.peerEndpoint,
    targetNodeId: config.peerNodeId, kind: "checkpoint-status",
    payload: recoverStalePending ? { recoverStalePending: true } : {},
    signal: AbortSignal.timeout(30_000),
  }));
}

/** One copy/switch at a time on this computer, from the first peer
 * check (not just inside the coordinator): a second Copy press while
 * one is preparing must not clear the first copy's reservation on the
 * backup computer as "stale". */
let copyOperationActive: "copy" | "switch" | null = null;
function acquireCopyOperation(kind: "copy" | "switch" = "copy"): () => void {
  if (copyOperationActive) {
    conflict("operation-in-progress",
      copyOperationActive === "switch"
        ? "switching is already running on this computer; wait for it to finish"
        : "copying is already running on this computer; wait for it to finish");
  }
  copyOperationActive = kind;
  return () => { copyOperationActive = null; };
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
  readonly code = "ha_activation_unavailable";
  readonly statusCode = 503;
  constructor() {
    super("Switching is not ready on this computer because backup-computer setup is not saved here yet. Finish steps 1 and 2 in Settings on both computers, copy the latest data once, then switch.");
    this.name = "HaActivationUnavailableError";
  }
}

/** Plain server log for copy/switch start, success and exact failure
 * reason — the toast and the log must tell the same story. */
function logHaOperation(
  action: string, status: "success" | "error", message: string,
  meta: Record<string, unknown> = {},
) {
  logServerAction({
    level: status === "error" ? "warn" : "info",
    layer: "service", action, status, message, meta,
  });
}

function operationFailureReason(error: unknown): string {
  if (error instanceof ClusterStateError) return error.reason;
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : "unexpected";
}

/** Map coordinator phases to the plain live-progress stages. */
function reportCoordinatorProgress(progress: {
  phase: string; datasetId?: string; bytesTransferred: number;
  bytesTotal: number; filesTransferred?: number; filesTotal?: number;
}) {
  const stage = progress.phase === "transfer" ? "copying" as const
    : progress.phase === "verify" || progress.phase === "isolate" ||
        progress.phase === "handoff" || progress.phase === "activate"
      ? "checking" as const
      : progress.phase === "done" ? "checking" as const
      : "preparing" as const;
  updateCopyProgress({
    stage,
    currentLabel: datasetLabel(progress.datasetId) ??
      (stage === "preparing" ? "pausing apps and checking folders"
        : stage === "checking" ? "backup computer checking the copy" : null),
    ...(progress.bytesTotal > 0 ? {
      bytesTransferred: progress.bytesTransferred,
      bytesTotal: progress.bytesTotal,
    } : {}),
    ...(progress.filesTotal !== undefined ? {
      filesTransferred: progress.filesTransferred ?? null,
      filesTotal: progress.filesTotal,
    } : {}),
  });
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
  const releaseCopy = acquireCopyOperation("switch");
  try {
  const node = await provisionHaNode();
  const { config, adapter } = await adapterConfig(node);
  beginCopyProgress("sending");
  const action = kind === "failback" ? "settings.ha.failback" : "settings.ha.switchover";
  logHaOperation(action, "success",
    `${kind === "failback" ? "Switching back to the other computer" : "Switching to the backup computer"} (${config.peerEndpoint.host}:${config.peerEndpoint.port}) started. ` +
    "Apps pause while the final copy is made.",
    { datasets: config.datasets.map(d => d.datasetId).join(",") });
  try {
    // Post-isolation recovery: a previous switchover that failed after
    // isolation is completed (grant re-issued), never restarted from scratch
    // and never un-quarantined.
    const existing = parseClusterState(await node.stateStore.load());
    const result = existing.operation &&
        (existing.operation.stage === "isolated" || existing.operation.stage === "checkpointed")
      ? await resumeManualSwitchover({
          ports: sourcePorts(node, config, adapter),
          signal: AbortSignal.timeout(15 * 60_000),
        })
      : await (async () => {
          // The scope's previousCheckpointDigest is the TARGET's journal head,
          // which only the target knows (critical after failover/reverse sync);
          // remotePreviousDigest validates it strictly and refuses while the
          // target has a pending checkpoint — before any app stops.
          let previousCheckpointDigest: string | null;
          try {
            // Fresh switch (not resume): clear a stale unfinished copy
            // on the backup computer automatically first.
            previousCheckpointDigest = await remotePreviousDigest(node, config, true);
          } catch (error) {
            await node.audit.append({
              code: "handoff", result: "failed", peerId: config.peerNodeId,
              reason: auditReasonFor(operationFailureReason(error)),
            }).catch(() => undefined);
            throw error;
          }
          return runManualSwitchover({
            ports: sourcePorts(node, config, adapter),
            targetNodeId: config.peerNodeId, kind, planDigest: config.planDigest,
            previousCheckpointDigest,
            datasets: config.datasets, homeioDatabaseDatasetId: dbDatasetId(config),
            signal: AbortSignal.timeout(12 * 60 * 60_000),
            onProgress: reportCoordinatorProgress,
          });
        })();
    logHaOperation(action, "success",
      `Switching finished: the other computer is now the main computer (generation ${result.generation}).`,
      { generation: result.generation });
    finishCopyProgress(true,
      "Switching finished. The other computer is now the main computer. You stay signed in there.");
    return result;
  } catch (error) {
    // The progress card/toast must carry the exact plain reason, not a
    // generic line that can overwrite the API error in the UI.
    finishCopyProgress(false, plainHaError(error, "Switching").message);
    const reason = operationFailureReason(error);
    logHaOperation(action, "error",
      `Switching stopped [reason: ${reason}]: ` +
      `${error instanceof Error ? error.message : "unknown error"}. ` +
      "Ownership did not move unless the activity log shows isolation/handoff succeeded.",
      { reason });
    throw error;
  }
  } finally {
    releaseCopy();
  }
}

/** Copy button on either computer: main copies directly; backup asks
 * the main computer to copy to it. Switching stays main-only. */
export async function runHaCopyNow() {
  const status = await getHaStatus().catch(() => null);
  if (status && (status.role === "standby" || status.role === "quarantined")) {
    return requestHaCopyFromBackup();
  }
  return runHaSyncNow();
}

/** Manual "sync now" ordinary replication to the configured peer. */
export async function runHaSyncNow() {
  if (copyOperationActive === "switch") {
    conflict("operation-in-progress",
      "switching is already running on this computer; wait for it to finish");
  }
  if (copyOperationActive === "copy") {
    // Already copying (another click, tab or the schedule): show the
    // live progress instead of a conflict. The running copy is the
    // one that finishes; this press changes nothing.
    return {
      alreadyCopying: true as const,
      progress: getCopyProgress(),
      message: "Already copying the latest data. Showing live progress below.",
    };
  }
  const releaseCopy = acquireCopyOperation();
  try {
    return await runHaSyncNowLocked();
  } finally {
    releaseCopy();
  }
}

async function runHaSyncNowLocked() {
  beginCopyProgress("sending");
  const node = await provisionHaNode();
  const { config, adapter } = await adapterConfig(node);
  // Ownership may have changed since the cached disposition (admission,
  // promotion); re-verify against durable state + peer before deciding.
  // Peer probe can transiently fail "busy" right after admission while
  // the standby finishes writing its journal; retry briefly instead of
  // making the operator click Sync again.
  for (let attempt = 0; attempt < 20 && !haSharedWritesAllowed(); attempt++) {
    await refreshHaRuntime().catch(() => undefined);
    if (!haSharedWritesAllowed()) await new Promise(r => setTimeout(r, 500));
  }
  if (!haSharedWritesAllowed()) {
    finishCopyProgress(false,
      "Copying could not start. Check the backup computer is on and reachable, then press Copy latest data now again.");
    throw new HaActionError(
      "Copying cannot start yet. This computer could not check with the backup computer which computer is main. " +
      "Check the backup computer is on and reachable, wait a few seconds, then press Copy latest data now again. Nothing was copied or stopped.",
      [], 409,
    );
  }
  const ports = sourcePorts(node, config, adapter);
  const signal = AbortSignal.timeout(12 * 60 * 60_000);
  // A live scan is not a quiesced snapshot: when file/app datasets are
  // configured, fence managed writers first (quiesce waits for terminal
  // lifecycle states and records tunnel state), capture, then resume
  // exactly what was stopped — on success and on failure. Writers outside
  // Homeio's management remain an operator caveat, as with switchover.
  const needsBarrier = config.datasets.some(d => d.kind !== "database-checkpoint");
  logHaOperation("settings.ha.sync", "success",
    `Copying the latest data to the backup computer (${config.peerEndpoint.host}:${config.peerEndpoint.port}) started` +
    `${needsBarrier ? "; apps pause while copying" : ""}.`,
    { datasets: config.datasets.map(d => d.datasetId).join(",") });
  let failure: unknown;
  let result: Awaited<ReturnType<typeof runReplication>> | undefined;
  let replicationEntered = false;
  try {
    // Ask the backup computer for its last finished copy BEFORE stopping
    // apps: a pending/mismatched checkpoint there fails fast with apps
    // still running, instead of after a quiesce/resume cycle.
    // Fresh Copy: the backup computer clears its own unfinished copy
    // from an earlier failed/interrupted attempt automatically (owner
    // + operation checked there), so retrying just works.
    updateCopyProgress({ stage: "preparing", currentLabel: "checking the backup computer" });
    const previousCheckpointDigest = await remotePreviousDigest(node, config, true);
    if (needsBarrier) {
      updateCopyProgress({ stage: "preparing", currentLabel: "pausing apps" });
      await ports.quiesce(signal);
    }
    replicationEntered = true;
    result = await runReplication({
      ports,
      targetNodeId: config.peerNodeId, planDigest: config.planDigest,
      previousCheckpointDigest,
      datasets: config.datasets, homeioDatabaseDatasetId: dbDatasetId(config),
      signal, onProgress: reportCoordinatorProgress,
    });
  } catch (error) {
    failure = error;
    if (!replicationEntered) {
      // The coordinator audits failures inside replication; failures
      // before it (peer checkpoint check, app quiesce) must still land
      // in the Logs view with their exact reason.
      await node.audit.append({
        code: "replication", result: "failed", peerId: config.peerNodeId,
        reason: auditReasonFor(operationFailureReason(error)),
      }).catch(() => undefined);
    }
  }
  if (needsBarrier) {
    // Resume exactly what quiesce stopped. A resume failure must never
    // mask the original copy failure (that hid the real sync reason
    // behind a second vague conflict): log it, and only surface it
    // when the copy itself succeeded.
    try {
      await ports.resume(new AbortController().signal);
    } catch (resumeError) {
      const reason = operationFailureReason(resumeError);
      logHaOperation("settings.ha.sync", "error",
        `Apps did not restart cleanly after copying [reason: ${reason}]: ` +
        `${resumeError instanceof Error ? resumeError.message : "unknown error"}. ` +
        "Check each app in Homeio and start it if needed.",
        { reason });
      failure ??= resumeError;
    }
  }
  if (failure) {
    const reason = operationFailureReason(failure);
    finishCopyProgress(false,
      `${plainHaError(failure, "Copying the latest data").message} ` +
      "Nothing was finished on the backup computer; an unfinished copy is cleared automatically on the next Copy.");
    logHaOperation("settings.ha.sync", "error",
      `Copying the latest data stopped [reason: ${reason}]: ` +
      `${failure instanceof Error ? failure.message : "unknown error"}.`,
      { reason });
    throw failure;
  }
  finishCopyProgress(true,
    "Copy finished. The backup computer has the latest checked saved copy.");
  logHaOperation("settings.ha.sync", "success",
    `Copying finished: ${result!.transferredBytes ?? result!.bytes} bytes sent to the backup computer` +
    `${result!.reusedBytes ? ` (${result!.reusedBytes} unchanged bytes were already there)` : ""}.`,
    { bytes: result!.transferredBytes ?? result!.bytes });
  return result!;
}

let peerProgressCache: { atMs: number; progress: HaCopyProgress | null } | null = null;

/** This computer's live copy progress plus the other computer's, for the
 * Backup computer page. The peer is only asked while a copy is active
 * here (or was very recently), at most every 2s, so an idle status poll
 * never hammers the other computer. */
export async function getHaCopyProgress(): Promise<{
  copyProgress: HaCopyProgress; peerCopyProgress: HaCopyProgress | null;
}> {
  const copyProgress = getCopyProgress();
  const recentlyActive = copyProgress.active ||
    (copyProgress.updatedAtMs > 0 && Date.now() - copyProgress.updatedAtMs < 30_000);
  if (!recentlyActive || !haEnabled()) {
    return { copyProgress, peerCopyProgress: peerProgressCache?.progress ?? null };
  }
  if (peerProgressCache && Date.now() - peerProgressCache.atMs < 2_000) {
    return { copyProgress, peerCopyProgress: peerProgressCache.progress };
  }
  let peerCopyProgress: HaCopyProgress | null = null;
  try {
    const node = await provisionHaNode();
    const { config } = await adapterConfig(node);
    const status = await sendHaControlMessage({
      ...operationalContext(node), endpoint: config.peerEndpoint,
      targetNodeId: config.peerNodeId, kind: "checkpoint-status", payload: {},
      signal: AbortSignal.timeout(5_000),
    });
    peerCopyProgress = peerProgressFromStatus(status);
  } catch {
    peerCopyProgress = peerProgressCache?.progress ?? null;
  }
  peerProgressCache = { atMs: Date.now(), progress: peerCopyProgress };
  // Backup-requested copy: while this computer is still waiting for the
  // main computer (nothing received yet), mirror the main computer's
  // live stage/percent and its exact finish/failure here too. Once data
  // starts arriving, this computer's own receiving counters take over.
  const local = getCopyProgress();
  if (peerCopyProgress && local.active && local.direction === "receiving" &&
      local.bytesTotal === null) {
    if (peerCopyProgress.stage === "failed") {
      finishCopyProgress(false, peerCopyProgress.message ??
        "Copying stopped on the main computer. Nothing was finished here; press Copy latest data now again.");
    } else if (peerCopyProgress.stage === "done" && !peerCopyProgress.active) {
      finishCopyProgress(true,
        "Copy finished. This computer has the latest checked saved copy.");
    } else if (peerCopyProgress.active) {
      updateCopyProgress({
        stage: peerCopyProgress.stage === "idle" ? "preparing" : peerCopyProgress.stage,
        currentLabel: peerCopyProgress.currentLabel ??
          "main computer is copying the latest data",
        percent: peerCopyProgress.percent,
        bytesTransferred: peerCopyProgress.bytesTransferred,
        bytesTotal: peerCopyProgress.bytesTotal,
        filesTransferred: peerCopyProgress.filesTransferred,
        filesTotal: peerCopyProgress.filesTotal,
      });
    }
  }
  return { copyProgress: getCopyProgress(), peerCopyProgress };
}

/** Reserve a recipient scope against the local journal: no pending
 * checkpoint, previous digest is exactly the committed head, and the new
 * checkpoint is not the committed one. Idempotent for the same scope. */
async function admitRecipientScope(
  node: HaNode, scope: ReturnType<typeof validateRecipientRequest>,
): Promise<void> {
  let ledger = await localCheckpointLedger(node);
  const reservation = await recipientAdmission(node).load();
  const stalePending = Boolean(ledger?.pending) ||
    Boolean(reservation &&
      reservation.checkpointId !== ledger?.committed?.set.scope.checkpointId &&
      reservation.checkpointId !== scope.checkpointId);
  if (stalePending) {
    // A new copy from the authenticated owner (validated by the caller
    // against membership/plan/generation) supersedes its own unfinished
    // copy: clear the stale pending checkpoint automatically, unless a
    // receive is running here right now. Committed data is untouched.
    const state = parseClusterState(await node.stateStore.load());
    const recovery = await recoverStalePendingCheckpoint({
      journal: state.membership ? new ReplicaCheckpointJournal(node.paths.journal, {
        clusterId: state.membership.clusterId, targetNodeId: state.nodeId,
      }) : null,
      reservation: recipientAdmission(node),
      ownerNodeId: scope.sourceNodeId,
      generation: scope.generation,
      ownerFreshCopy: true,
    });
    if (recovery.pending) {
      conflict("recipient-checkpoint-pending", recovery.detail);
    }
    if (recovery.recovered) {
      logHaOperation("settings.ha.sync", "success",
        `Cleared an unfinished copy automatically before copying: ${recovery.detail}.`,
        { recovered: recovery.discardedCheckpointId?.slice(0, 8) ?? "" });
      ledger = await localCheckpointLedger(node);
    }
  }
  if (ledger?.pending) conflict("recipient-checkpoint-pending");
  if (scope.previousCheckpointDigest !== (ledger?.committed?.set.digest ?? null)) {
    conflict("recipient-previous-checkpoint-mismatch");
  }
  if (scope.checkpointId === ledger?.committed?.set.scope.checkpointId) {
    conflict("recipient-same-checkpoint");
  }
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
      scope.planDigest !== config.planDigest) {
    conflict(scope.planDigest !== config.planDigest
      ? "plan-digest-mismatch" : "control-peer-mismatch",
      `role=${state.role} generation=${state.membership?.generation ?? "none"}`);
  }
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
  const { adapter } = await adapterConfig(node);
  registerHaOwnershipVerifier();
  // Reload the saved setup for every message instead of capturing it at
  // listener start: installing an app / upgrading the copied-folder set
  // on the main computer reconciles its config immediately, and a stale
  // captured dataset set here would refuse the copy with a vague
  // conflict until this computer restarted. The bind endpoint stays the
  // one the listener started on.
  const freshConfig = () => adapterConfig(node);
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
        const { config } = await freshConfig();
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
      const { config, adapter } = await freshConfig();
      if (message.kind === "recipient-offer") {
        try {
          const scope = await recipientOfferScope(node, config, peer, message.payload);
          await admitRecipientScope(node, scope);
          return await durableRecipientOffer(operationalContext(node), node.paths.recipient, scope);
        } catch (error) {
          // Backup-side Logs must not stay silent when a copy stops
          // before the checkpoint offer (plan mismatch, stale pending).
          await node.audit.append({
            code: "replication", result: "failed", peerId: peer,
            reason: auditReasonFor(operationFailureReason(error)),
          }).catch(() => undefined);
          logHaOperation("settings.ha.sync", "error",
            `Receiving the latest data stopped before it started [reason: ${operationFailureReason(error)}].`,
            { reason: operationFailureReason(error) });
          throw error;
        }
      }
      if (message.kind === "checkpoint-offer") {
        const payload = message.payload as { receipt: never; offers: never };
        const reservation = await recipientAdmission(node).load();
        const scope = checkpointScopeSchema.parse((payload.receipt as { payload?: { set?: { scope?: unknown } } })?.payload?.set?.scope);
        if (!reservation) {
          conflict("recipient-checkpoint-pending",
            "no copy reservation was admitted before the checkpoint offer; the earlier recipient-offer step did not complete");
        }
        if (JSON.stringify(scope) !== JSON.stringify(reservation)) {
          conflict("recipient-previous-checkpoint-mismatch",
            "the offered copy does not match the admitted copy reservation");
        }
        const receive = receiveCheckpointAdapter(node, adapter, config.datasets);
        beginActiveReceive(scope.checkpointId);
        beginCopyProgress("receiving");
        // Backup-side Logs: receiving events under the same Copy filter
        // as the main computer's sending events (start/finish/fail with
        // plain reasons; progress itself is live in the progress card,
        // not spammed into the bounded audit ring).
        await node.audit.append({
          code: "replication", result: "started", peerId: peer,
          generation: scope.generation,
        }).catch(() => undefined);
        let result: Awaited<ReturnType<typeof receive>>;
        try {
          result = await receive({ receipt: payload.receipt, offers: payload.offers, signal });
        } catch (error) {
          finishCopyProgress(false,
            `${plainHaError(error, "Receiving the latest data").message} ` +
            "The unfinished copy is cleared automatically on the next Copy from the main computer.");
          await node.audit.append({
            code: "replication", result: "failed", peerId: peer,
            generation: scope.generation,
            reason: auditReasonFor(operationFailureReason(error)),
          }).catch(() => undefined);
          logHaOperation("settings.ha.sync", "error",
            `Receiving the latest data stopped [reason: ${operationFailureReason(error)}]: ` +
            `${error instanceof Error ? error.message : "unknown error"}. ` +
            "The unfinished copy is cleared automatically on the next Copy.",
            { reason: operationFailureReason(error) });
          throw error;
        } finally {
          endActiveReceive(scope.checkpointId);
        }
        finishCopyProgress(true,
          "Copy finished. This computer has the latest checked saved copy.");
        await node.audit.append({
          code: "replication", result: "succeeded", peerId: peer,
          generation: scope.generation,
        }).catch(() => undefined);
        logHaOperation("settings.ha.sync", "success",
          "Receiving finished: this computer has the latest checked saved copy.");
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
      if (message.kind === "copy-request") {
        // Backup computer asks; main computer decides and owns the copy.
        // Authenticated peer + membership/generation already checked by
        // the control transport. Switching can never be requested here.
        const payload = z.strictObject({}).safeParse(message.payload);
        if (!payload.success) conflict("peer-rejected", "copy-request payload was not empty");
        const state = parseClusterState(await node.stateStore.load());
        if (state.role !== "primary" || !state.membership ||
            state.membership.primaryNodeId !== state.nodeId ||
            config.peerNodeId !== peer) {
          conflict("copy-request-not-main",
            `role=${state.role} peerIsConfigured=${config.peerNodeId === peer}`);
        }
        if (copyOperationActive === "switch") {
          conflict("operation-in-progress",
            "switching is already running on the main computer; wait for it to finish");
        }
        const alreadyCopying = copyOperationActive === "copy";
        if (!alreadyCopying) {
          // Start now, answer immediately: progress/failure are live on
          // both computers and in the activity log, not held in this
          // request. runHaSyncNow safety-checks ownership itself.
          void runHaSyncNow().catch(() => undefined);
        }
        logHaOperation("settings.ha.sync", "success",
          alreadyCopying
            ? "Backup computer asked to copy; a copy is already running on this main computer."
            : "Backup computer asked to copy; copying the latest data to it now.");
        return {
          accepted: true, alreadyCopying,
          message: alreadyCopying
            ? "Already copying the latest data. Showing live progress below."
            : "The main computer accepted and is copying the latest data here. Showing live progress below.",
        };
      }
      if (message.kind === "replication-interval") {
        const payload = z.strictObject({
          replicationIntervalMinutes: z.number().int().min(1).max(60).nullable(),
        }).safeParse(message.payload);
        if (!payload.success) conflict("replication-interval-invalid");
        const state = parseClusterState(await node.stateStore.load());
        if (!state.membership || config.peerNodeId !== peer) {
          conflict("peer-not-member", "interval update from a computer outside this pair");
        }
        const saved = await new HaConfigStore(node.paths.config).save({
          ...config,
          replicationIntervalMinutes: payload.data.replicationIntervalMinutes,
          replicationIntervalVersion: 1,
        });
        await ensureHaReplicationScheduler(saved);
        peerScheduleCache = null;
        return { accepted: true, replicationIntervalMinutes: saved.replicationIntervalMinutes };
      }
      if (message.kind === "checkpoint-status") {
        const payload = message.payload as { recoverStalePending?: unknown } | null;
        return localCheckpointStatus(node, {
          peerNodeId: peer,
          recoverStalePending: payload?.recoverStalePending === true,
        });
      }
      return conflict("control-peer-mismatch", `unknown control message kind=${message.kind}`);
    },
  });
}

export type HaListenerAfterSave = {
  listenerStarted: boolean;
  restartRequired: boolean;
  message: string;
};
let lastListenerAfterSave: HaListenerAfterSave = {
  listenerStarted: false, restartRequired: false,
  message: "The backup-computer connection will start when setup is saved.",
};

/** Restart the control listener with fresh config after a save, so no
 * Homeio/container restart is needed. Pre-admission the setup listener
 * owns the port; that is not a failure and needs no restart either. */
export async function restartHaControlListenerAfterConfigSave(): Promise<HaListenerAfterSave> {
  if (!serverEnv.HOMEIO_HA_LISTEN_HOST) {
    lastListenerAfterSave = {
      listenerStarted: false, restartRequired: true,
      message: "Setup saved, but HOMEIO_HA_LISTEN_HOST is not set, so the backup-computer connection cannot start. Set it to this computer's LAN/Tailscale IP address and restart Homeio once (Docker: docker compose restart; native: restart the Homeio service), then Approve.",
    };
    return lastListenerAfterSave;
  }
  try {
    // Pre-admission claimed standby: setup listener owns the port.
    // Close any control listener first (it may have stolen the port at
    // boot), then (re)start setup instead of control.
    if (controlListener) {
      await controlListener.close().catch(() => undefined);
      controlListener = null;
    }
    if (await ensureHaSetupListener().catch(() => false)) {
      lastListenerAfterSave = {
        listenerStarted: true, restartRequired: false,
        message: "Setup saved and the setup connection is running. No Homeio restart is needed. Approve on the main computer.",
      };
      return lastListenerAfterSave;
    }
    await startHaControlListenerService(serverEnv.HOMEIO_HA_LISTEN_HOST);
    lastListenerAfterSave = {
      listenerStarted: true, restartRequired: false,
      message: "Setup saved and the backup-computer connection restarted automatically. No Homeio restart is needed. Save the matching setup on the other computer too.",
    };
  } catch {
    lastListenerAfterSave = setupListener
      ? {
          listenerStarted: false, restartRequired: false,
          message: "Setup saved. This computer is ready for joining. The main connection starts automatically after approval. No Homeio restart is needed.",
        }
      : {
          listenerStarted: false, restartRequired: true,
          message: "Setup saved, but the backup-computer connection could not restart automatically. Restart Homeio now before Approve (Docker: docker compose restart; native: restart the Homeio service), then return to step 2.",
        };
  }
  return lastListenerAfterSave;
}

export function haListenerStatusAfterConfigSave(): HaListenerAfterSave {
  return lastListenerAfterSave;
}

/** Live local capabilities for preflight. Docker API version from the
 * engine socket (fail closed if unreachable) unless explicitly overridden. */
export async function haCapabilities() {
  let dockerApi = serverEnv.HOMEIO_HA_DOCKER_API;
  if (!dockerApi) {
    const { dockerCall } = await import("@/lib/server/modules/docker/engine");
    const response = await dockerCall("/version", { timeoutMs: 5000 })
      .catch(() => { throw new HaActionError(DOCKER_SOCKET_MESSAGE, [], 409); });
    if (response.statusCode >= 400) throw new HaActionError(DOCKER_SOCKET_MESSAGE, [], 409);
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

/** Safe auto-fill defaults for setup: this node's endpoint from env, the
 * configured files root, and a private staging root inside the HA state
 * directory (node-local, excluded from replication). */
export function haSetupDefaults(node: HaNode) {
  if (!serverEnv.HOMEIO_HA_LISTEN_HOST) conflict();
  return {
    localEndpoint: {
      host: serverEnv.HOMEIO_HA_LISTEN_HOST,
      port: serverEnv.HOMEIO_HA_LISTEN_PORT,
    },
    filesRoot: serverEnv.FILES_ROOT,
    stagingRoot: join(node.paths.root, "staging"),
  };
}

/** Defaults for the setup form (no secrets; session-readable like config).
 * Without HOMEIO_HA_LISTEN_HOST, this node's own address is auto-detected
 * (LAN first, then Tailscale) so setup can pre-fill it; the listener itself
 * still binds only the configured env address. Null only when HA is off or
 * the node has no private IPv4 address at all. */
export async function getHaSetupDefaults() {
  const paths = haPaths();
  if (!haEnabled() || !paths) return null;
  const localHost = resolveOwnHost({
    envHost: serverEnv.HOMEIO_HA_LISTEN_HOST,
    addresses: localAddresses(),
    defaultRouteIface: defaultRouteInterface(),
  });
  if (!localHost) return null;
  return {
    localHost,
    localHostAutoDetected: !serverEnv.HOMEIO_HA_LISTEN_HOST,
    localPort: serverEnv.HOMEIO_HA_LISTEN_PORT,
    filesRoot: serverEnv.FILES_ROOT,
    stagingRoot: join(paths.root, "staging"),
  };
}

let setupListener: { close: () => Promise<void> } | null = null;

/**
 * Standby side: serve the pinned setup channel while a claimed join intent
 * with auto-setup consent is outstanding. Started after claim and on boot;
 * closed when admission completes (the control listener takes the port).
 * Every handler re-verifies through the existing config/preflight/admission
 * code — consent only removes the manual JSON carry-over, never a check.
 */
export async function ensureHaSetupListener(): Promise<boolean> {
  if (setupListener) return true;
  if (!haEnabled() || !serverEnv.HOMEIO_HA_LISTEN_HOST) return false;
  const node = await provisionHaNode().catch(() => null);
  if (!node) return false;
  const intent = await node.joinIntent.load().catch(() => null);
  if (!intent || intent.autoSetup !== true || intent.status !== "claimed") return false;
  const defaults = haSetupDefaults(node);
  setupListener = await startHaSetupListener({
    endpoint: defaults.localEndpoint,
    local: node.identity,
    peerNodeId: intent.primaryNodeId,
    peerCertificate: intent.primaryCertificate,
    invitationId: intent.invitationId,
    handler: async (message: HaSetupMessage) => {
      const fresh = await provisionHaNode();
      const current = await fresh.joinIntent.load();
      if (!current || current.autoSetup !== true) {
        // Consent is checked locally on every message; without the
        // standby admin's grant the primary gets a clear reason and
        // nothing is configured. Consent is never inferred remotely.
        throw new HaSetupRejectedError("consent-required");
      }
      if (current.invitationId !== message.invitationId ||
          current.primaryNodeId !== message.fromNodeId) {
        throw new HaSetupRejectedError("invitation-mismatch");
      }
      const payload = message.payload as {
        primaryEndpoint?: PrivateEndpoint; planDigest?: string;
        receipt?: unknown; evidence?: unknown;
      };
      if (message.kind === "prepare") {
        if (!payload.primaryEndpoint) conflict();
        // Subnet may have changed since join: the pinned primary's current
        // endpoint replaces the stale join-time endpoint in the intent and
        // (via buildAndSaveHaConfig below) the saved config.
        await fresh.joinIntent.reconcilePrimaryEndpoint(
          current.invitationId, current.primaryNodeId, payload.primaryEndpoint,
        );
        const local = haSetupDefaults(fresh);
        await buildAndSaveHaConfig({
          peerEndpoint: payload.primaryEndpoint,
          localEndpoint: local.localEndpoint,
          peerNodeId: current.primaryNodeId,
          filesRoot: local.filesRoot,
          stagingRoot: local.stagingRoot,
          planDigest: "0".repeat(64),
        });
        const collected = await collectHaPreflight();
        if (collected.kind !== "target") conflict();
        return { ...collected, localEndpoint: local.localEndpoint };
      }
      if (message.kind === "configure") {
        if (!payload.primaryEndpoint || !payload.planDigest) conflict();
        await fresh.joinIntent.reconcilePrimaryEndpoint(
          current.invitationId, current.primaryNodeId, payload.primaryEndpoint,
        );
        const local = haSetupDefaults(fresh);
        await buildAndSaveHaConfig({
          peerEndpoint: payload.primaryEndpoint,
          localEndpoint: local.localEndpoint,
          peerNodeId: current.primaryNodeId,
          filesRoot: local.filesRoot,
          stagingRoot: local.stagingRoot,
          planDigest: payload.planDigest,
        });
        return { configured: true };
      }
      // admission: signed receipt + evidence, verified exactly as manual.
      const acknowledgment = await acceptHaAdmission({
        receipt: payload.receipt, evidence: payload.evidence,
      });
      // Hand the port to the operational control listener; no restart.
      // Deferred: closing now would destroy this very response socket
      // before the acknowledgment reaches the primary.
      const closing = setupListener;
      setupListener = null;
      const timer = setTimeout(() => {
        void (async () => {
          await closing?.close().catch(() => undefined);
          if (serverEnv.HOMEIO_HA_LISTEN_HOST) {
            await startHaControlListenerService(serverEnv.HOMEIO_HA_LISTEN_HOST)
              .catch(() => undefined);
          }
        })();
      }, 500);
      timer.unref();
      return { acknowledgment };
    },
  });
  return true;
}

/**
 * Standby side, elevated admin action: grant automated-setup consent after
 * pairing — the recovery path for a node that joined on an older build
 * (or with the consent box unchecked), which otherwise leaves the primary
 * unable to finish setup. Consent is recorded durably in the join intent
 * first, then the pinned setup listener is started; the listener handler
 * re-checks the durable flag on every message. Idempotent: pressing it
 * again re-starts the listener if it is not running.
 */
export async function grantHaAutoSetupConsent(): Promise<{ status: "consented" }> {
  if (!serverEnv.HOMEIO_HA_LISTEN_HOST) {
    throw new HaActionError(
      "Automatic setup needs this computer's backup-computer address (HOMEIO_HA_LISTEN_HOST) set to its LAN/Tailscale IP address so the main computer can reach it. Set it and restart Homeio once, then press Allow automated setup again.",
      [], 409,
    );
  }
  const node = await provisionHaNode();
  const state = parseClusterState(await node.stateStore.load());
  const intent = await node.joinIntent.load().catch(() => null);
  if (state.role !== "standalone" || intent?.status !== "claimed") {
    throw new HaActionError(
      intent?.status === "claiming"
        ? "Joining is not confirmed yet, so automatic setup cannot be allowed here yet. Check the waiting computer on the main computer first. Do not reset either computer."
        : state.role === "primary"
          ? "Automatic setup is allowed on the backup computer, not on the main computer. Open Backup computer settings on the backup computer, step 2, and press Allow automated setup there. Then approve here."
          : "This computer has not joined and is not waiting for approval, so there is nothing to allow automatic setup for. Join in step 1 first, or finish approval with the expert steps.",
      [], 409,
    );
  }
  await node.joinIntent.grantAutoSetup();
  const listening = await ensureHaSetupListener().catch(() => false);
  if (!listening) {
    throw new HaActionError(
      "Automatic setup is allowed on this computer and saved, but its setup connection could not start. Check HOMEIO_HA_LISTEN_HOST is this computer's own LAN/Tailscale IP address and the port is free. Restart Homeio, then press Allow automated setup again.",
      [], 409,
    );
  }
  await node.audit.append({ code: "pairing", result: "succeeded" }).catch(() => undefined);
  return { status: "consented" };
}

export type HaAutoSetupResult =
  | { allowed: false; issues: unknown[] }
  | { allowed: true; generation: number; peerNodeId: string };

/** Validate the admin-typed standby address for consent recovery. */
function validateAutoSetupPeerInput(options: { peerHost?: string; peerPort?: number }): string | undefined {
  const peerHost = options.peerHost?.trim() || undefined;
  if (peerHost) {
    try { parsePrivateEndpoint({ host: peerHost, port: 47821 }); }
    catch {
      throw new HaActionError("That backup computer IP address cannot be used.", [
        { field: "peerHost", message: "Enter the backup computer's private LAN or Tailscale IP address (for example 192.168.1.11), not a public IP address or hostname." },
      ]);
    }
  }
  if (options.peerPort !== undefined &&
      (!Number.isInteger(options.peerPort) || options.peerPort < 1024 || options.peerPort > 65535)) {
    throw new HaActionError("That backup computer port cannot be used.", [
      { field: "peerPort", message: "Enter the backup computer port, a whole number between 1024 and 65535 (default 47821)." },
    ]);
  }
  return peerHost;
}

/** Plain operator error for a failed setup prepare: operation, reason and
 * next step, with the standby-IP field flagged when the admin typed it. */
function haSetupPrepareFailure(
  error: HaSetupRejectedError, peerEndpoint: PrivateEndpoint, peerHost?: string,
): HaActionError {
  const message =
    error.reason === "consent-required"
      ? "The backup computer has not allowed automatic setup, so nothing was set up or approved. On the backup computer, open Backup computer settings, step 2, and press Allow automated setup. Then press Approve & finish here again."
      : error.reason === "invitation-mismatch"
        ? "The backup computer answered for a different invitation, so nothing was set up or approved. Check both computers show the same joining step. If they disagree, cancel the waiting invitation and join again with a fresh code."
        : error.reason === "unreachable"
          ? `Could not reach the backup computer at ${peerEndpoint.host}:${peerEndpoint.port}, or the computer answering there is not the paired backup computer. Check the backup computer IP address, that Allow automated setup was pressed on the backup computer (step 2), and that both computers are on the same home or Tailscale network, then try again.`
          : "The backup computer refused automatic setup, so nothing was approved. Check Backup computer settings on both computers, then try again — or use the expert steps.";
  return new HaActionError(
    message,
    peerHost ? [{ field: "peerHost", message: "Check this is the backup computer's LAN/Tailscale IP address." }] : [],
    409,
  );
}

/**
 * Primary side, one elevated admin action: auto-configure both nodes,
 * collect both preflights, build+assess evidence, and only if allowed
 * approve admission, deliver the signed receipt to the standby over the
 * pinned setup channel, record its acknowledgment, and start the control
 * listener. Blocked preflight stops before any membership change and
 * returns the report issues for the UI. Manual Advanced flow is unchanged.
 *
 * Consent recovery: a standby that paired without automated-setup consent
 * (older build, or the box was unchecked) has no consent/endpoint in the
 * pending record. The admin enters the standby's IP here; setup "prepare"
 * is sent to that endpoint over pinned mTLS (the pending certificate pins
 * the standby's identity), and the standby's listener serves it only if
 * its local admin granted consent for this invitation. Only a successful
 * prepare records consent+endpoint into the pending record — consent is
 * never fabricated from the primary side. Without the standby grant,
 * prepare fails with the reason and nothing is recorded or admitted.
 */
export async function runHaAutoSetup(
  options: { peerHost?: string; peerPort?: number } = {},
): Promise<HaAutoSetupResult> {
  const peerHost = validateAutoSetupPeerInput(options);
  const node = await provisionHaNode();
  const state = parseClusterState(await node.stateStore.load());
  if (state.role !== "primary" || !state.membership || state.operation) {
    throw new HaActionError(
      state.role === "standalone"
        ? "Approve & finish runs on the main computer. This computer is not main yet. Make it main in step 1, or open Backup computer settings on the main computer."
        : "Approve & finish runs on the main computer only. Open Backup computer settings on the main computer, step 2, and approve there.",
      [], 409,
    );
  }
  const scope = pairingScope(node, state);
  const pending = await node.pairing.pending(scope);
  if (!pending) {
    throw new HaActionError(
      "No backup computer is waiting for approval. Create a join code in step 1 and join from the backup computer first, then approve here.",
      [], 409,
    );
  }
  if (!pending.certificate) {
    throw new HaActionError(
      "The backup computer did not prove its identity when it joined, so automatic setup cannot safely continue. Use the expert steps, or cancel the waiting invitation and join again with a fresh code.",
      [], 409,
    );
  }
  const consented = pending.setup?.autoSetup === true;
  if (!consented && !peerHost) {
    throw new HaActionError(
      "The backup computer did not allow automatic setup when it joined. On the backup computer, open Backup computer settings, step 2, and press Allow automated setup. Then enter its IP address here and press Approve & finish again.",
      [{ field: "peerHost", message: "Enter the backup computer's LAN/Tailscale IP address so this computer can reach it." }],
      409,
    );
  }
  const local = haSetupDefaults(node);
  // Endpoint reconciliation: admin-typed address wins, then the address
  // recorded at join/consent, then any saved config. A successful pinned
  // prepare below rewrites the pending record + saved config on both
  // nodes, so a subnet change since pairing self-heals on retry.
  const savedConfig = await getHaConfig().catch(() => null);
  const peerEndpoint = parsePrivateEndpoint({
    host: peerHost ?? pending.setup?.endpoint.host ?? savedConfig?.peerEndpoint.host,
    port: options.peerPort ?? pending.setup?.endpoint.port ??
      savedConfig?.peerEndpoint.port ?? serverEnv.HOMEIO_HA_LISTEN_PORT,
  });
  let stage = "reaching the backup computer";
  const stageFailure = (error: unknown): never => {
    if (error instanceof HaActionError) throw error;
    if (error instanceof HaSetupRejectedError) {
      throw haSetupPrepareFailure(error, peerEndpoint, peerHost);
    }
    const code = error instanceof ClusterStateError ? error.code : "unexpected";
    console.error(`[backup computer] automatic setup stopped while ${stage} code=${code}`,
      error instanceof Error ? error.stack : error);
    throw new HaActionError(
      `Approve & finish stopped while ${stage}. The backup computer was not approved. ` +
      `Check the backup computer IP address above is its current LAN/Tailscale address ` +
      `(currently trying ${peerEndpoint.host}:${peerEndpoint.port}), that Allow automated ` +
      `setup was pressed on the backup computer (step 2), then press Approve & finish again. ` +
      `Saved addresses on both computers update automatically. If it keeps failing, ` +
      `cancel the waiting invitation and join again with a fresh code.`,
      [{ field: "peerHost", message: "Check this is the backup computer's current LAN/Tailscale IP address." }],
      409,
    );
  };
  const send = (kind: "prepare" | "configure" | "admission", payload: unknown) =>
    sendHaSetupMessage({
      endpoint: peerEndpoint, local: node.identity,
      peerNodeId: pending.nodeId, peerCertificate: pending.certificate!,
      invitationId: pending.invitationId, kind, payload,
    });

  let prepared: { kind: string; measuredAt: number; preflight: unknown };
  let evidence: ReturnType<typeof buildHaEvidence>["evidence"];
  let receipt: Awaited<ReturnType<typeof approveHaPeer>>;
  try {
  prepared = await send("prepare", { primaryEndpoint: local.localEndpoint }) as typeof prepared;
  if (prepared.kind !== "target") conflict();
  stage = "saving the backup computer address";
  if (!consented || pending.setup?.endpoint.host !== peerEndpoint.host ||
      pending.setup?.endpoint.port !== peerEndpoint.port) {
    // Successful prepare over the pinned channel is the proof of the
    // standby's local grant; record consent+endpoint durably, then
    // continue with the existing automated setup below.
    await node.pairing.recordSetupConsent(scope, pending.invitationId, pending.nodeId, peerEndpoint);
    await node.audit.append({ code: "pairing", result: "succeeded", peerId: pending.nodeId,
      generation: state.membership.generation }).catch(() => undefined);
  }
  stage = "saving this computer's setup";
  await buildAndSaveHaConfig({
    peerEndpoint, localEndpoint: local.localEndpoint,
    peerNodeId: pending.nodeId, filesRoot: local.filesRoot,
    stagingRoot: local.stagingRoot, planDigest: "0".repeat(64),
  });
  stage = "running checks on this computer";
  const collected = await collectHaPreflight();
  if (collected.kind !== "source") conflict();
  stage = "checking the results";
  const built = buildHaEvidence({
    source: collected.preflight, target: prepared.preflight,
    invitationId: pending.invitationId,
    generation: state.membership.generation,
    sourceMeasuredAt: collected.measuredAt,
    targetMeasuredAt: prepared.measuredAt,
  });
  evidence = built.evidence;
  const report = built.report;
  await node.audit.append({
    code: "preflight", result: report.allowed ? "succeeded" : "blocked",
    peerId: pending.nodeId, generation: state.membership.generation,
  });
  if (!report.allowed) return { allowed: false, issues: report.issues };

  stage = "saving the approved setup";
  await buildAndSaveHaConfig({
    peerEndpoint, localEndpoint: local.localEndpoint,
    peerNodeId: pending.nodeId, filesRoot: local.filesRoot,
    stagingRoot: local.stagingRoot, planDigest: evidence.approvedPlanDigest,
  });
  stage = "setting up the backup computer";
  await send("configure", {
    primaryEndpoint: local.localEndpoint, planDigest: evidence.approvedPlanDigest,
  });
  stage = "approving the backup computer";
  receipt = await approveHaPeer({
    invitationId: pending.invitationId, certificate: pending.certificate, evidence,
  });
  stage = "sending approval to the backup computer";
  const admitted = await send("admission", { receipt, evidence }) as {
    acknowledgment: unknown;
  };
  stage = "saving the backup computer's confirmation";
  await acknowledgeHaAdmission({
    receipt, acknowledgment: admitted.acknowledgment,
    invitationId: pending.invitationId,
  });
  } catch (error) {
    stageFailure(error);
  }
  if (serverEnv.HOMEIO_HA_LISTEN_HOST) {
    await startHaControlListenerService(serverEnv.HOMEIO_HA_LISTEN_HOST)
      .catch(() => undefined);
  }
  // The standby swaps its setup listener for the control listener just
  // after acknowledging; wait until it answers so ownership verifies and
  // the first sync can run immediately, with no restart and no retry.
  for (let attempt = 0; attempt < 40; attempt++) {
    const probe = await probePeerStatus({
      ...operationalContext(node), endpoint: peerEndpoint,
      targetNodeId: pending.nodeId, signal: AbortSignal.timeout(2000),
    }).catch(() => null);
    if (probe?.result === "reachable") break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  await refreshHaRuntime().catch(() => undefined);
  const after = parseClusterState(await node.stateStore.load());
  return {
    allowed: true,
    generation: after.membership?.generation ?? state.membership.generation + 1,
    peerNodeId: pending.nodeId,
  };
}

/** Build + save the standard setup from the simple form. The copied
 * folders are worked out automatically (database, files, app stacks and
 * app data — see dataset-plan.ts) and expert values are computed here,
 * never typed by hand. The plan digest comes from the approved checks and
 * must match on both computers. Expert layouts can still PUT a full
 * config, which is upgraded to include the app folders on save.
 * Copy cadence: an explicit `replicationIntervalMinutes` (including
 * `null` = manual-only opt-out) is saved as given; when omitted, an
 * interval already saved on this computer is preserved, and a first-time
 * setup gets the scheduled default (see config.ts) instead of
 * manual-only. The scheduler itself starts at boot from the saved setup
 * (instrumentation), so a newly saved interval takes effect on restart. */
export async function buildAndSaveHaConfig(input: {
  peerEndpoint: unknown; localEndpoint: unknown; peerNodeId: string;
  filesRoot: string; stagingRoot: string; planDigest: string;
  replicationIntervalMinutes?: number | null;
  photoEmbeddingDimensions?: { face?: number; clip?: number };
}): Promise<HaConfig> {
  const fields: { field: string; message: string }[] = [];
  const endpointField = (field: string, value: unknown, label: string) => {
    try { parsePrivateEndpoint(value); }
    catch { fields.push({ field, message: `${label} must be a private home or Tailscale address with a port between 1024 and 65535.` }); }
  };
  endpointField("peerEndpoint", input.peerEndpoint, "Other computer's address");
  endpointField("localEndpoint", input.localEndpoint, "This computer's address");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.peerNodeId ?? "")) {
    fields.push({ field: "peerNodeId", message: "This must be the other computer's ID (shown on its Backup computer page)." });
  }
  if (!/^[a-f0-9]{64}$/.test(input.planDigest ?? "")) {
    fields.push({ field: "planDigest", message: "This expert value is missing or wrong. Run the checks again so Homeio can work it out automatically." });
  }
  if (!input.filesRoot?.startsWith("/")) {
    fields.push({ field: "filesRoot", message: "Files folder must be a full path on this computer." });
  }
  if (!input.stagingRoot?.startsWith("/")) {
    fields.push({ field: "stagingRoot", message: "Holding folder must be a full path on this computer." });
  }
  if (fields.length) throw new HaActionError("Some backup-computer settings need fixing.", fields);
  const { createHash } = await import("node:crypto");
  const { access } = await import("node:fs/promises");
  await access(input.filesRoot).catch(() => {
    throw new HaActionError("The files folder does not exist on this computer.", [
      { field: "filesRoot", message: "This folder was not found on this computer. Check the path or create the folder, then save again." },
    ]);
  });
  const plan = planDefaultHaDatasets({
    ...defaultHaDatasetRoots(input.filesRoot),
    stagingRoot: input.stagingRoot,
  });
  // App stacks / app data folders may not exist yet on a fresh computer;
  // create them so the checks and the first copy can measure them.
  for (const root of Object.values(plan.sourceRoots)) {
    await mkdir(root, { recursive: true }).catch(() => {
      throw new HaActionError(
        `Homeio could not create or open the folder ${root}, which it needs to copy ` +
        "apps and files to the backup computer. Check the folder belongs to Homeio, then save again.",
        [], 409,
      );
    });
  }
  for (const root of Object.values(plan.stagingRoots)) {
    await ensurePrivateDirectory(root);
  }
  const layoutDigest = createHash("sha256").update(JSON.stringify([
    "homeio-ha-layout-v2", input.planDigest, plan.datasets.map((d) => d.datasetId),
    plan.sourceRoots, plan.stagingRoots,
  ])).digest("hex");
  const existing = await getHaConfig();
  return saveHaConfig({
    version: 1,
    peerEndpoint: input.peerEndpoint,
    localEndpoint: input.localEndpoint,
    peerNodeId: input.peerNodeId,
    datasets: plan.datasets,
    sourceRoots: plan.sourceRoots,
    stagingRoots: plan.stagingRoots,
    planDigest: input.planDigest,
    layoutDigest,
    maxBundleBytes: 8 * 1024 * 1024 * 1024,
    replicationIntervalMinutes: resolveReplicationIntervalMinutes({
      requested: input.replicationIntervalMinutes,
      existing: existing?.replicationIntervalMinutes,
    }),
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

/**
 * Leave / reset HA on this node (accidental join, dual-primary recovery,
 * decommission). Archives every HA record under reset-<timestamp>/ inside
 * the HA state root (nothing is deleted, app data is never touched), then
 * provisions a fresh standalone identity so the node can rejoin with
 * IP + code. A multi-member primary must fail over or remove the other
 * member first; a handoff in progress blocks reset.
 */
export async function resetHaEnrollment(): Promise<
  | { reset: true; previousRole: string }
  | { reset: false; reason: string }
> {
  const node = await provisionHaNode();
  const state = node.state;
  if (state.operation && state.operation.stage !== "committed") {
    return { reset: false, reason: "Switching computers is in progress. Wait for it to finish, then leave." };
  }
  if (state.role === "primary" && (state.membership?.members.length ?? 1) > 1) {
    return {
      reset: false,
      reason: "This is the main computer and another computer is paired with it. " +
        "Switch to the other computer first, or remove it, then leave.",
    };
  }
  await node.audit.append({
    code: "recovery", result: "started", reason: "cancelled",
    generation: state.membership?.generation,
  }).catch(() => undefined);
  if (setupListener) { await setupListener.close().catch(() => undefined); setupListener = null; }
  if (controlListener) { await controlListener.close().catch(() => undefined); controlListener = null; }
  const { mkdir, rename, readdir } = await import("node:fs/promises");
  const archive = join(node.paths.root, `reset-${new Date().toISOString().replace(/[:.]/g, "-")}`);
  await mkdir(archive, { recursive: true, mode: 0o700 });
  const entries = await readdir(node.paths.root).catch(() => [] as string[]);
  for (const entry of entries) {
    if (entry.startsWith("reset-") || entry === "staging") continue;
    await rename(join(node.paths.root, entry), join(archive, entry)).catch(() => undefined);
  }
  await provisionHaNode();
  await refreshHaRuntime().catch(() => undefined);
  return { reset: true, previousRole: state.role };
}

/** Primary removes another member: membership generation advances and the
 * peer's trust is revoked, so it can no longer sync or receive handoffs. */
export async function removeHaMember(peerNodeId: string): Promise<
  | { removed: true; generation: number }
  | { removed: false; reason: string }
> {
  const node = await provisionHaNode();
  const state = node.state;
  if (state.role !== "primary" || !state.membership) {
    return { removed: false, reason: "Only the main computer can remove the other computer." };
  }
  if (peerNodeId === state.nodeId) {
    return { removed: false, reason: "Use Leave / reset to remove this computer itself." };
  }
  if (!state.membership.members.includes(peerNodeId)) {
    return { removed: false, reason: "That computer is not part of this pair." };
  }
  if (state.operation) {
    return { removed: false, reason: "Switching computers is in progress. Wait for it to finish." };
  }
  await node.pairing.revokeMember(state, peerNodeId).catch(() => false);
  const next = {
    ...state, revision: state.revision + 1,
    membership: {
      ...state.membership,
      generation: state.membership.generation + 1,
      members: state.membership.members.filter((member: string) => member !== peerNodeId),
    },
  };
  const saved = await node.stateStore.compareAndSwap(state.revision, next);
  await node.markerStore.advance(markerForState(state), saved).catch(() => undefined);
  await node.audit.append({
    code: "membership", result: "succeeded", peerId: peerNodeId,
    generation: saved.membership?.generation,
  }).catch(() => undefined);
  await refreshHaRuntime().catch(() => undefined);
  return { removed: true, generation: saved.membership!.generation };
}

/** Cancel an outstanding invitation / pending peer on the primary. */
export async function cancelHaPendingPeer(): Promise<{ cancelled: boolean; reason?: string }> {
  const node = await provisionHaNode();
  const state = node.state;
  if (state.role !== "primary") {
    return { cancelled: false, reason: "Only the main computer can cancel a waiting invitation. Use Leave on this computer instead." };
  }
  const pending = await node.pairing.pending(state).catch(() => null);
  const enrollment = await node.pairing.enrollmentStatus(state).catch(() => null);
  if (pending) await node.pairing.cancel(state, pending.invitationId);
  else if (enrollment?.status === "issued") await node.pairing.cancelUnclaimed(state, enrollment.invitationId);
  else return { cancelled: false, reason: "There is no waiting invitation to cancel." };
  await node.audit.append({ code: "pairing", result: "cancelled", reason: "cancelled" }).catch(() => undefined);
  return { cancelled: true };
}


export async function getHaHardwareCheck() {
  const paths = haPaths();
  let dockerApi: string | null = serverEnv.HOMEIO_HA_DOCKER_API ?? null;
  if (!dockerApi) {
    try {
      const { dockerCall } = await import("@/lib/server/modules/docker/engine");
      const response = await dockerCall("/version", { timeoutMs: 3000 });
      if (response.statusCode < 400) {
        const version = String((JSON.parse(response.body) as { ApiVersion?: unknown }).ApiVersion ?? "");
        dockerApi = /^\d{1,3}\.\d{1,3}$/.test(version) ? version : null;
      }
    } catch { dockerApi = null; }
  }
  return collectHardwareCheck({
    storageRoot: paths?.root ?? serverEnv.FILES_ROOT,
    dockerApi,
    minFreeBytes: serverEnv.HOMEIO_HA_MIN_FREE_GIB === undefined
      ? undefined
      : serverEnv.HOMEIO_HA_MIN_FREE_GIB * 1024 ** 3,
  });
}
