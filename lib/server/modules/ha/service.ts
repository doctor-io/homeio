import "server-only";

import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { createAdmissionAcknowledgment, createAdmissionReceipt, verifyAdmissionReceipt } from "./admission-receipt";
import { HaAuditStore } from "./audit";
import { startBootstrapListener } from "./bootstrap-transport";
import { EnrollmentMarkerStore, markerForState } from "./enrollment-marker";
import { encodeJoinCode } from "./join-code";
import { JoinIntentStore } from "./join-intent";
import { inspectPeerCertificate, NodeIdentityStore, type NodeIdentity } from "./node-identity";
import { PairingStore, type PairingScope } from "./pairing";
import { parsePrivateEndpoint, type PrivateEndpoint } from "./private-endpoint";
import { haEnabled, haPaths, refreshHaRuntime } from "./runtime";
import { ClusterStateError, parseClusterState, validateSuccessor, type ClusterState } from "./state";
import { ClusterStateStore } from "./state-store";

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
  const recorded = await node.stateStore.compareAndSwap(previous.revision, next);
  if (recorded.membership) {
    if (previous.membership) {
      await node.markerStore.advance(markerForState(previous), recorded);
    } else {
      await node.markerStore.initialize(recorded);
    }
  }
  node.state = recorded;
  await refreshHaRuntime().catch(() => undefined);
  return recorded;
}

/** Standalone -> single-member primary (generation 1). The node keeps
 * serving; a standby joins later through the join-code flow. */
export async function createHaCluster(): Promise<ClusterState> {
  const node = await provisionHaNode();
  const state = parseClusterState(await node.stateStore.load());
  if (state.role !== "standalone" || state.membership || state.operation) conflict();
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
  const endpoint: PrivateEndpoint = parsePrivateEndpoint(endpointInput);
  const node = await provisionHaNode();
  const state = parseClusterState(await node.stateStore.load());
  const scope = pairingScope(node, state);
  const { invitation, token } = await node.pairing.issue(scope);
  if (bootstrapListener) await bootstrapListener.close().catch(() => undefined);
  bootstrapListener = await startBootstrapListener({
    endpoint, local: node.identity, invitation, pairing: node.pairing,
    loadState: () => node.stateStore.load(),
  });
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
  await node.joinIntent.prepare(code, node.identity, state);
  await node.joinIntent.claim(code, node.identity, state);
  await node.audit.append({ code: "pairing", result: "succeeded" });
  return { status: "claimed" };
}

export async function pendingHaPeer(): Promise<{
  invitationId: string; nodeId: string; certificatePin: string;
} | null> {
  const node = await provisionHaNode();
  const state = parseClusterState(await node.stateStore.load());
  const pending = await node.pairing.pending(pairingScope(node, state));
  if (!pending) return null;
  return {
    invitationId: pending.invitationId, nodeId: pending.nodeId,
    certificatePin: pending.certificate ? inspectPeerCertificate(pending.certificate, pending.nodeId).pin : "",
  };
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
  const state = parseClusterState(await node.stateStore.load());
  const scope = pairingScope(node, state);
  const pending = await node.pairing.pending(scope);
  if (!pending || pending.invitationId !== options.invitationId) conflict();
  await node.pairing.stageApproval(
    state, scope.primaryCertificatePin, options.invitationId, options.certificate, options.evidence,
  );
  const next = validateSuccessor(state, {
    ...state, revision: state.revision + 1,
    membership: {
      ...state.membership!, generation: state.membership!.generation + 1,
      members: [...state.membership!.members, pending.nodeId],
    },
  });
  const recorded = await recordHaState(node, state, next);
  await node.pairing.activateApproved(recorded, options.invitationId, options.evidence);
  const receipt = await createAdmissionReceipt(recorded, node.identity, node.pairing, options.invitationId);
  await node.audit.append({ code: "admission", result: "started", peerId: pending.nodeId,
    generation: recorded.membership!.generation });
  return receipt;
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
  const state = parseClusterState(await node.stateStore.load());
  const intent = await node.joinIntent.load();
  if (!intent) conflict();
  await node.joinIntent.approvePreflight(intent.invitationId, options.evidence);
  await node.joinIntent.saveAdmission(options.receipt, node.identity, state);
  const saved = await node.joinIntent.load();
  if (!saved) conflict();
  const verified = verifyAdmissionReceipt(saved.receipt, saved, node.identity, state);
  if (verified.standby.revision !== state.revision) {
    await node.markerStore.initialize(verified.standby);
    await node.stateStore.compareAndSwap(state.revision, verified.standby);
    node.state = verified.standby;
  }
  await node.pairing.installReceivedTrust(options.receipt, saved, node.identity, verified.standby);
  const marker = await node.markerStore.load();
  const ack = createAdmissionAcknowledgment(saved, node.identity, verified.standby, marker);
  await node.audit.append({ code: "admission", result: "succeeded",
    generation: verified.standby.membership!.generation });
  await refreshHaRuntime().catch(() => undefined);
  return ack;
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
}
