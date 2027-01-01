import "server-only";

import { createHash, sign, verify, X509Certificate } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { inspectPeerCertificate, type NodeIdentity, type PeerCertificate } from "./node-identity";
import type { PairingStore, PeerGrant } from "./pairing";
import { markerForState, parseEnrollmentMarker } from "./enrollment-marker";
import type { JoinIntent } from "./join-intent";
import { ClusterStateError, parseClusterState, type ClusterState } from "./state";

const id = z.uuid();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const counter = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const millis = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const MAX_RECEIPT_LIFETIME = 120_000;
const rosterEntry = z.strictObject({
  grantId: id, nodeId: id, certificate: z.string().max(4096), pin: digest,
  publicKey: z.string().regex(/^[A-Za-z0-9_-]{59}$/),
});
const payloadSchema = z.strictObject({
  version: z.literal(1), invitationId: id, clusterId: id, primaryNodeId: id, primaryPin: digest,
  targetNodeId: id, targetPin: digest, sourceGeneration: counter, generation: counter,
  sourceMembership: digest, preflightPlanDigest: digest, preflightMeasurementDigest: digest,
  issuedAt: millis, expiresAt: millis, roster: z.array(rosterEntry).min(2).max(33),
});
const receiptSchema = z.strictObject({
  payload: payloadSchema, signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
});
export type AdmissionReceipt = z.infer<typeof receiptSchema>;
export type AdmissionRosterEntry = z.infer<typeof rosterEntry>;

function conflict(): never { throw new ClusterStateError("conflict"); }
export function parseAdmissionReceipt(input: unknown): AdmissionReceipt {
  const result = receiptSchema.safeParse(input);
  if (!result.success) throw new ClusterStateError("invalid");
  return result.data;
}
function signedBytes(payload: AdmissionReceipt["payload"]): Buffer {
  return Buffer.from(JSON.stringify(["homeio/ha/admission-receipt/v1", payload]), "utf8");
}
function receiptSignature(receipt: AdmissionReceipt, certificate: string): boolean {
  const signature = Buffer.from(receipt.signature, "base64url");
  return signature.length === 64 && signature.toString("base64url") === receipt.signature &&
    verify(null, signedBytes(receipt.payload), new X509Certificate(certificate).publicKey, signature);
}
function validReceiptWindow(payload: AdmissionReceipt["payload"]): boolean {
  return payload.issuedAt <= Date.now() + 30_000 && payload.expiresAt > payload.issuedAt &&
    payload.expiresAt - payload.issuedAt <= MAX_RECEIPT_LIFETIME;
}

function freshReceipt(payload: AdmissionReceipt["payload"]): boolean {
  return validReceiptWindow(payload) && Date.now() < payload.expiresAt;
}
function memberDigest(members: readonly string[]): string {
  return createHash("sha256").update(JSON.stringify([...members].sort()), "utf8").digest("hex");
}

/** Sign ONLY an active, exact-generation locally approved membership decision.
 * The coordinator must independently enforce the boot marker and fencing before
 * writing membership/activating trust. This function does not change state. */
export async function createAdmissionReceipt(stateInput: unknown, local: NodeIdentity, pairing: PairingStore, invitationId: string): Promise<AdmissionReceipt> {
  const state = parseClusterState(stateInput);
  if (state.role !== "primary" || !state.membership || state.operation || local.nodeId !== state.nodeId) conflict();
  const { grant, roster } = await pairing.admissionSnapshot(state, invitationId);
  const primary = inspectPeerCertificate(local.certificate, local.nodeId);
  const members = [...roster, { grantId: state.membership.clusterId, ...primary }].sort((a, b) => a.nodeId.localeCompare(b.nodeId));
  if (new Set(members.map(member => member.grantId)).size !== members.length) conflict();
  const now = Date.now();
  const payload = payloadSchema.parse({
    version: 1, invitationId, clusterId: state.membership.clusterId, primaryNodeId: state.nodeId, primaryPin: primary.pin,
    targetNodeId: grant.peer.nodeId, targetPin: grant.peer.pin, sourceGeneration: grant.sourceGeneration,
    generation: state.membership.generation, sourceMembership: grant.sourceMembership,
    preflightPlanDigest: grant.preflightPlanDigest, preflightMeasurementDigest: grant.preflightMeasurementDigest,
    issuedAt: now, expiresAt: now + MAX_RECEIPT_LIFETIME, roster: members,
  });
  return { payload, signature: sign(null, signedBytes(payload), local.privateKey).toString("base64url") };
}

function checkedRoster(payload: AdmissionReceipt["payload"]): PeerCertificate[] {
  const result: PeerCertificate[] = [];
  const ids = new Set<string>(), pins = new Set<string>(), keys = new Set<string>(), grants = new Set<string>();
  for (const entry of payload.roster) {
    const cert = inspectPeerCertificate(entry.certificate, entry.nodeId);
    if (cert.pin !== entry.pin || cert.publicKey !== entry.publicKey || ids.has(cert.nodeId) ||
        pins.has(cert.pin) || keys.has(cert.publicKey) || grants.has(entry.grantId)) conflict();
    ids.add(cert.nodeId); pins.add(cert.pin); keys.add(cert.publicKey); grants.add(entry.grantId);
    result.push(cert);
  }
  if (memberDigest(result.filter(peer => peer.nodeId !== payload.targetNodeId).map(peer => peer.nodeId)) !== payload.sourceMembership) conflict();
  return result;
}

function assertIntentScope(receipt: AdmissionReceipt, intent: JoinIntent, local: NodeIdentity, state: ClusterState) {
  const { payload } = receipt;
  // Expiry gates first acceptance. A crash after the exact authenticated
  // receipt was durably accepted must not force a new invitation or reset.
  // This exception cannot authorize a different receipt, generation or role.
  const accepted = intent.status === "admission-received" &&
    isDeepStrictEqual(intent.receipt, receipt);
  if ((intent.status !== "claimed" && intent.status !== "claiming" && intent.status !== "admission-received") ||
      state.nodeId !== local.nodeId || local.nodeId !== intent.nodeId ||
      payload.invitationId !== intent.invitationId || payload.clusterId !== intent.clusterId ||
      payload.primaryNodeId !== intent.primaryNodeId || payload.primaryPin !== intent.primaryPin ||
      payload.targetNodeId !== intent.nodeId || payload.targetPin !== intent.nodePin ||
      payload.sourceGeneration !== intent.sourceGeneration || payload.generation !== intent.sourceGeneration + 1 ||
      !intent.approvedPlanDigest || payload.preflightPlanDigest !== intent.approvedPlanDigest ||
      !(accepted ? validReceiptWindow(payload) : freshReceipt(payload))) conflict();
}

function matchingStandby(state: ClusterState, membership: NonNullable<ClusterState["membership"]>): ClusterState {
  if (state.role === "standalone") return parseClusterState({ ...state, role: "standby", revision: state.revision + 1, membership });
  if (state.role === "standby" && state.membership && !state.operation &&
      state.membership.clusterId === membership.clusterId && state.membership.generation === membership.generation &&
      state.membership.primaryNodeId === membership.primaryNodeId &&
      memberDigest(state.membership.members) === memberDigest(membership.members)) return state;
  return conflict();
}

/** Verify the exact primary pinned by the join code, local certificate, local
 * admin preflight plan consent, receipt freshness, signature and roster.
 * Return a proposed standby state only. Never writes a store or starts apps.
 * An interrupted admission may reconcile an already recorded identical standby
 * state; a newer membership or any primary role must not be rolled back. */
export function verifyAdmissionReceipt(receiptInput: unknown, intent: JoinIntent, local: NodeIdentity, stateInput: unknown): {
  receipt: AdmissionReceipt; standby: ClusterState; roster: AdmissionRosterEntry[];
} {
  const receipt = parseAdmissionReceipt(receiptInput);
  const { payload } = receipt;
  const state = parseClusterState(stateInput);
  assertIntentScope(receipt, intent, local, state);

  const primary = inspectPeerCertificate(intent.primaryCertificate, intent.primaryNodeId);
  const own = inspectPeerCertificate(local.certificate, local.nodeId);
  if (primary.pin !== intent.primaryPin || own.pin !== intent.nodePin) conflict();
  if (!receiptSignature(receipt, primary.certificate)) conflict();

  const roster = checkedRoster(payload);
  const sender = roster.find(peer => peer.nodeId === primary.nodeId);
  const target = roster.find(peer => peer.nodeId === own.nodeId);
  if (!sender || !target || sender.certificate !== primary.certificate || target.certificate !== own.certificate ||
      !payload.roster.some(entry => entry.nodeId === own.nodeId && entry.grantId === intent.invitationId)) conflict();
  const membership = { clusterId: payload.clusterId, primaryNodeId: primary.nodeId,
    generation: payload.generation, members: roster.map(peer => peer.nodeId) };
  const standby = matchingStandby(state, membership);
  return { receipt, standby, roster: payload.roster };
}

const acknowledgmentSchema = z.strictObject({
  version: z.literal(1), invitationId: id, clusterId: id, generation: counter, nodeId: id,
  receiptDigest: digest, signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
});
export type AdmissionAcknowledgment = z.infer<typeof acknowledgmentSchema>;
function receiptDigest(receipt: AdmissionReceipt): string {
  return createHash("sha256").update(JSON.stringify(["homeio/ha/receipt-hash/v1", receipt]), "utf8").digest("hex");
}
function ackBytes(ack: Omit<AdmissionAcknowledgment, "signature">): Buffer {
  return Buffer.from(JSON.stringify(["homeio/ha/admission-ack/v1", ack.version, ack.invitationId,
    ack.clusterId, ack.generation, ack.nodeId, ack.receiptDigest]), "utf8");
}

/** The receiver acknowledges only after its exact standby state, enrollment
 * anchor and signed receipt have been persisted. The local runtime guard
 * still must independently enforce actual isolation; this is not fencing. */
export function createAdmissionAcknowledgment(intent: JoinIntent, local: NodeIdentity, stateInput: unknown, markerInput: unknown): AdmissionAcknowledgment {
  const state = parseClusterState(stateInput);
  if (state.role !== "standby" || intent.status !== "admission-received" || !intent.receipt ||
      JSON.stringify(parseEnrollmentMarker(markerInput)) !== JSON.stringify(markerForState(state))) conflict();
  const { receipt } = verifyAdmissionReceipt(intent.receipt, intent, local, state);
  const payload = receipt.payload;
  const ack = { version: 1 as const, invitationId: payload.invitationId, clusterId: payload.clusterId,
    generation: payload.generation, nodeId: state.nodeId, receiptDigest: receiptDigest(receipt) };
  return { ...ack, signature: sign(null, ackBytes(ack), local.privateKey).toString("base64url") };
}

function assertReceiptGrant(payload: AdmissionReceipt["payload"], state: ClusterState, grant: PeerGrant) {
  if (!state.membership) conflict();
  if (grant.status !== "active" || payload.invitationId !== grant.invitationId || payload.targetNodeId !== grant.peer.nodeId ||
      payload.sourceMembership !== grant.sourceMembership ||
      payload.targetPin !== grant.peer.pin || payload.sourceGeneration !== grant.sourceGeneration ||
      payload.preflightPlanDigest !== grant.preflightPlanDigest || payload.preflightMeasurementDigest !== grant.preflightMeasurementDigest ||
      payload.clusterId !== state.membership.clusterId || payload.generation !== state.membership.generation ||
      memberDigest(payload.roster.map(peer => peer.nodeId)) !== memberDigest(state.membership.members)) conflict();
}

/** Verify both signatures and exact active grant/current membership. The
 * future RPC route must ALSO authenticate the actual TLS peer. */
export function verifyAdmissionAcknowledgment(receiptInput: unknown, ackInput: unknown, local: NodeIdentity, state: ClusterState, grant: PeerGrant): void {
  const receipt = parseAdmissionReceipt(receiptInput);
  const parsed = acknowledgmentSchema.safeParse(ackInput);
  if (!parsed.success) conflict();
  const ack = parsed.data, { payload } = receipt;
  const primary = inspectPeerCertificate(local.certificate, local.nodeId);
  if (state.role !== "primary" || !state.membership || state.operation || state.nodeId !== local.nodeId ||
      payload.primaryNodeId !== local.nodeId || payload.primaryPin !== primary.pin || !validReceiptWindow(payload) ||
      !receiptSignature(receipt, primary.certificate)) conflict();
  // An acknowledgment confirms the signed, current active grant; it does
  // not approve a new peer. A late ack for a durably accepted receipt is safe
  // to reconcile only while the exact membership and grant still match.
  assertReceiptGrant(payload, state, grant);
  if (ack.invitationId !== payload.invitationId || ack.clusterId !== payload.clusterId || ack.generation !== payload.generation ||
      ack.nodeId !== grant.peer.nodeId || ack.receiptDigest !== receiptDigest(receipt)) conflict();
  const signature = Buffer.from(ack.signature, "base64url");
  if (signature.length !== 64 || signature.toString("base64url") !== ack.signature ||
      !verify(null, ackBytes(ack), new X509Certificate(grant.peer.certificate).publicKey, signature)) conflict();
}
