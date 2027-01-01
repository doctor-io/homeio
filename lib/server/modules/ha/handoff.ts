import "server-only";

import { createHash, sign, verify, X509Certificate } from "node:crypto";
import { z } from "zod";
import { inspectPeerCertificate, type NodeIdentity, type PeerCertificate } from "./node-identity";
import { ClusterStateError, parseClusterState, validateSuccessor, type ClusterState } from "./state";

/**
 * Signed manual-handoff protocol (planned switchover / failback only).
 *
 * The source may sign a grant only from its durable `checkpointed` journal
 * stage: workloads already isolated/quarantined and the final checkpoint
 * digest recorded. The target accepts only with a verified committed local
 * checkpoint of exactly that digest, then records two durable steps
 * (standby -> quarantined -> primary) so generation/marker advance one at a
 * time and a crash mid-promotion leaves the node quarantined, never a second
 * writer. The target's signed acknowledgment lets the former source record
 * `committed` and, after verified reverse replication, reconcile to standby.
 *
 * This is NOT automatic failover: an unreachable primary cannot sign a grant,
 * so heartbeat loss alone can never produce one. Promotion of an unreachable
 * primary still requires genuine fencing / independently verified isolation
 * through a separate, explicit protocol that does not exist yet.
 */
const id = z.uuid().refine(value => value === value.toLowerCase());
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const millis = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const GRANT_MS = 10 * 60_000;

const grantPayloadSchema = z.strictObject({
  version: z.literal(1),
  operationId: id,
  kind: z.enum(["switchover", "failback"]),
  clusterId: id,
  sourceNodeId: id,
  targetNodeId: id,
  sourceGeneration: z.number().int().positive().max(Number.MAX_SAFE_INTEGER - 2),
  checkpointDigest: digest,
  sourcePin: digest,
  targetPin: digest,
  issuedAt: millis,
  expiresAt: millis,
});
const grantSchema = z.strictObject({
  payload: grantPayloadSchema,
  signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
});
export type HandoffGrant = z.infer<typeof grantSchema>;

const ackPayloadSchema = z.strictObject({
  version: z.literal(1),
  operationId: id,
  clusterId: id,
  sourceNodeId: id,
  targetNodeId: id,
  generation: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  checkpointDigest: digest,
  grantDigest: digest,
});
const ackSchema = z.strictObject({
  payload: ackPayloadSchema,
  signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
});
export type HandoffAcknowledgment = z.infer<typeof ackSchema>;

function conflict(detail?: string): never {
  throw new ClusterStateError("conflict", "switch-grant-mismatch", detail);
}
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new ClusterStateError("invalid");
  return result.data;
}
function grantBytes(payload: HandoffGrant["payload"]) {
  return Buffer.from(JSON.stringify(["homeio-ha-handoff-grant-v1", payload]), "utf8");
}
function ackBytes(payload: HandoffAcknowledgment["payload"]) {
  return Buffer.from(JSON.stringify(["homeio-ha-handoff-ack-v1", payload]), "utf8");
}
export function handoffGrantDigest(grantInput: unknown): string {
  const grant = parse(grantSchema, grantInput);
  return createHash("sha256").update(grantBytes(grant.payload))
    .update(Buffer.from(grant.signature, "ascii")).digest("hex");
}
function trustedPeer(trust: readonly PeerCertificate[], nodeId: string): PeerCertificate {
  const matches = trust.filter(peer => peer.nodeId === nodeId);
  if (matches.length !== 1) conflict();
  const inspected = inspectPeerCertificate(matches[0].certificate, nodeId);
  if (inspected.pin !== matches[0].pin || inspected.publicKey !== matches[0].publicKey) conflict();
  return inspected;
}
function validSignature(bytes: Buffer, signature: string, cert: PeerCertificate): boolean {
  const raw = Buffer.from(signature, "base64url");
  return raw.length === 64 && raw.toString("base64url") === signature &&
    verify(null, bytes, new X509Certificate(cert.certificate).publicKey, raw);
}

/** Source side. Requires the durable checkpointed stage; caller must have
 * already proven workload isolation and final-checkpoint transfer. */
export function createHandoffGrant(options: {
  state: ClusterState;
  local: NodeIdentity;
  trust: readonly PeerCertificate[];
}): HandoffGrant {
  const state = parseClusterState(options.state);
  const op = state.operation;
  const cluster = state.membership;
  if (!op || !cluster || state.role !== "quarantined" || op.stage !== "checkpointed" ||
      !op.checkpointDigest || op.sourceNodeId !== state.nodeId ||
      options.local.nodeId !== state.nodeId || cluster.primaryNodeId !== null ||
      cluster.generation !== op.sourceGeneration + 1) conflict();
  const source = inspectPeerCertificate(options.local.certificate, state.nodeId);
  const target = trustedPeer(options.trust, op.targetNodeId);
  const now = Date.now();
  const payload = parse(grantPayloadSchema, {
    version: 1, operationId: op.id, kind: op.kind, clusterId: cluster.clusterId,
    sourceNodeId: state.nodeId, targetNodeId: op.targetNodeId,
    sourceGeneration: op.sourceGeneration, checkpointDigest: op.checkpointDigest,
    sourcePin: source.pin, targetPin: target.pin,
    issuedAt: now, expiresAt: now + GRANT_MS,
  });
  const signature = sign(null, grantBytes(payload), options.local.privateKey).toString("base64url");
  if (!validSignature(grantBytes(payload), signature, source)) conflict();
  return { payload, signature };
}

/** Restrict outgoing handoff traffic to the exact durable, signed grant. */
export function verifyOutgoingHandoffGrant(options: {
  grant: unknown; state: ClusterState; local: NodeIdentity;
  trust: readonly PeerCertificate[];
}): HandoffGrant {
  const grant = parse(grantSchema, options.grant);
  const state = parseClusterState(options.state);
  const op = state.operation;
  const cluster = state.membership;
  const payload = grant.payload;
  if (!cluster || !op || state.role !== "quarantined" || op.stage !== "checkpointed" ||
      cluster.primaryNodeId !== null || cluster.generation !== op.sourceGeneration + 1 ||
      state.nodeId !== options.local.nodeId || op.sourceNodeId !== state.nodeId ||
      payload.sourceNodeId !== state.nodeId || payload.targetNodeId !== op.targetNodeId ||
      payload.operationId !== op.id || payload.kind !== op.kind ||
      payload.clusterId !== cluster.clusterId || payload.sourceGeneration !== op.sourceGeneration ||
      payload.checkpointDigest !== op.checkpointDigest) conflict();
  const source = inspectPeerCertificate(options.local.certificate, state.nodeId);
  const target = trustedPeer(options.trust, op.targetNodeId);
  assertGrantSignatureAndFreshness(grant, source, target);
  return grant;
}

function assertGrantSignatureAndFreshness(grant: HandoffGrant, source: PeerCertificate, target: PeerCertificate) {
  const payload = grant.payload;
  const now = Date.now();
  if (source.pin !== payload.sourcePin || target.pin !== payload.targetPin ||
      !validSignature(grantBytes(payload), grant.signature, source) ||
      payload.issuedAt > now + 30_000 || payload.expiresAt <= payload.issuedAt ||
      payload.expiresAt - payload.issuedAt > GRANT_MS || now >= payload.expiresAt) conflict();
}

function verifyGrant(options: {
  grant: unknown;
  state: ClusterState;
  local: NodeIdentity;
  trust: readonly PeerCertificate[];
  committedCheckpointDigest: string;
}): HandoffGrant {
  const grant = parse(grantSchema, options.grant);
  const state = parseClusterState(options.state);
  const cluster = state.membership;
  const payload = grant.payload;
  if (!cluster || state.operation || options.local.nodeId !== state.nodeId ||
      payload.clusterId !== cluster.clusterId || payload.targetNodeId !== state.nodeId ||
      payload.sourceGeneration !== cluster.generation ||
      payload.checkpointDigest !== parse(digest, options.committedCheckpointDigest) ||
      !cluster.members.includes(payload.sourceNodeId)) conflict();
  const source = trustedPeer(options.trust, payload.sourceNodeId);
  const target = inspectPeerCertificate(options.local.certificate, state.nodeId);
  if (source.pin !== payload.sourcePin || target.pin !== payload.targetPin ||
      !validSignature(grantBytes(payload), grant.signature, source)) conflict();
  const now = Date.now();
  if (payload.issuedAt > now + 30_000 || payload.expiresAt <= payload.issuedAt ||
      payload.expiresAt - payload.issuedAt > GRANT_MS || now >= payload.expiresAt) conflict();
  return grant;
}

/** Target step 1: standby -> quarantined (gen+1, owner=null). Durably record
 * (state CAS + marker advance) before step 2; a crash here blocks writes. */
export function acceptHandoff(options: {
  grant: unknown;
  state: ClusterState;
  local: NodeIdentity;
  trust: readonly PeerCertificate[];
  committedCheckpointDigest: string;
}): ClusterState {
  const state = parseClusterState(options.state);
  const grant = verifyGrant({ ...options, state });
  if (state.role !== "standby" || state.membership?.primaryNodeId !== grant.payload.sourceNodeId) conflict();
  return validateSuccessor(state, {
    ...state, revision: state.revision + 1, role: "quarantined",
    membership: { ...state.membership, generation: state.membership.generation + 1, primaryNodeId: null },
  });
}

/** Target step 2: quarantined -> primary (gen+1). Re-verifies the grant
 * against the intermediate state; expiry still applies, so a stalled
 * promotion fails closed and needs a fresh grant from the source. */
export function completeHandoffPromotion(options: {
  grant: unknown;
  state: ClusterState;
  local: NodeIdentity;
  trust: readonly PeerCertificate[];
  committedCheckpointDigest: string;
}): ClusterState {
  const state = parseClusterState(options.state);
  // verifyGrant binds sourceGeneration to the standby generation (G); the
  // intermediate state is G+1, so verify against a rewound view, then check
  // the real intermediate shape explicitly.
  const grant = parse(grantSchema, options.grant);
  if (state.role !== "quarantined" || !state.membership ||
      state.membership.primaryNodeId !== null ||
      state.membership.generation !== grant.payload.sourceGeneration + 1) conflict();
  verifyGrant({
    ...options,
    state: {
      ...state, role: "standby",
      membership: { ...state.membership, generation: grant.payload.sourceGeneration,
        primaryNodeId: grant.payload.sourceNodeId },
    },
  });
  return validateSuccessor(state, {
    ...state, revision: state.revision + 1, role: "primary",
    membership: { ...state.membership, generation: state.membership.generation + 1, primaryNodeId: state.nodeId },
  });
}

/** Target acknowledgment, signed only from the promoted primary state. */
export function createHandoffAcknowledgment(options: {
  grant: unknown;
  state: ClusterState;
  local: NodeIdentity;
}): HandoffAcknowledgment {
  const grant = parse(grantSchema, options.grant);
  const state = parseClusterState(options.state);
  const cluster = state.membership;
  if (!cluster || state.role !== "primary" || state.operation ||
      options.local.nodeId !== state.nodeId ||
      grant.payload.targetNodeId !== state.nodeId ||
      grant.payload.clusterId !== cluster.clusterId ||
      cluster.primaryNodeId !== state.nodeId ||
      cluster.generation !== grant.payload.sourceGeneration + 2) conflict();
  const payload = parse(ackPayloadSchema, {
    version: 1, operationId: grant.payload.operationId, clusterId: cluster.clusterId,
    sourceNodeId: grant.payload.sourceNodeId, targetNodeId: state.nodeId,
    generation: cluster.generation, checkpointDigest: grant.payload.checkpointDigest,
    grantDigest: handoffGrantDigest(grant),
  });
  const self = inspectPeerCertificate(options.local.certificate, state.nodeId);
  const signature = sign(null, ackBytes(payload), options.local.privateKey).toString("base64url");
  if (!validSignature(ackBytes(payload), signature, self)) conflict();
  return { payload, signature };
}

/** Source side: verify the target's ack against the local checkpointed
 * journal before recording `committed` via advanceManualTransfer. */
export function verifyHandoffAcknowledgment(options: {
  acknowledgment: unknown;
  grant: unknown;
  state: ClusterState;
  trust: readonly PeerCertificate[];
}): void {
  const ack = parse(ackSchema, options.acknowledgment);
  const grant = parse(grantSchema, options.grant);
  const state = parseClusterState(options.state);
  const op = state.operation;
  if (!op || op.stage !== "checkpointed" || op.id !== ack.payload.operationId ||
      op.sourceNodeId !== state.nodeId || op.targetNodeId !== ack.payload.targetNodeId ||
      op.checkpointDigest !== ack.payload.checkpointDigest ||
      grant.payload.operationId !== op.id ||
      ack.payload.grantDigest !== handoffGrantDigest(grant) ||
      ack.payload.generation !== op.sourceGeneration + 2 ||
      ack.payload.clusterId !== state.membership?.clusterId ||
      ack.payload.sourceNodeId !== state.nodeId) conflict();
  const target = trustedPeer(options.trust, op.targetNodeId);
  if (target.pin !== grant.payload.targetPin ||
      !validSignature(ackBytes(ack.payload), ack.signature, target)) conflict();
}

/** Former source reconciliation: committed quarantined -> standby. Caller
 * must have verified reverse replication from the new primary (a committed
 * checkpoint whose source is the new owner) before calling; the digest of
 * that checkpoint is required evidence, never optional. */
export function reconcileFormerSource(options: {
  state: ClusterState;
  reverseCheckpointDigest: string;
  reverseCheckpointSourceNodeId: string;
}): ClusterState {
  const state = parseClusterState(options.state);
  const op = state.operation;
  parse(digest, options.reverseCheckpointDigest);
  if (!op || op.stage !== "committed" || state.role !== "quarantined" ||
      options.reverseCheckpointSourceNodeId !== op.targetNodeId ||
      options.reverseCheckpointDigest === op.checkpointDigest) conflict();
  return validateSuccessor(state, {
    ...state, revision: state.revision + 1, role: "standby", operation: null,
    membership: { ...state.membership!, primaryNodeId: op.targetNodeId },
  });
}

/** Abort is only possible before isolation is recorded. After isolation the
 * source stays quarantined until handoff completes or fencing is proven. */
export function abortPreparedTransfer(stateInput: ClusterState): ClusterState {
  const state = parseClusterState(stateInput);
  if (state.role !== "primary" || state.operation?.stage !== "prepared") conflict();
  return validateSuccessor(state, { ...state, revision: state.revision + 1, operation: null });
}
