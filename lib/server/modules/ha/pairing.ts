import "server-only";

import type { HaEnrollmentStatus } from "@/lib/shared/contracts/ha";

import { isDeepStrictEqual } from "node:util";

import {
  createHash, createPublicKey, randomBytes, randomUUID, timingSafeEqual, verify,
} from "node:crypto";
import { z } from "zod";
import { LocalRecordStore } from "./local-record";
import { ClusterStateError, parseClusterState, type ClusterState } from "./state";
import { bindPairedCertificate, inspectPeerCertificate, type PeerCertificate } from "./node-identity";
import { verifyPreflightApproval } from "./preflight";
import { verifyAdmissionReceipt, verifyAdmissionAcknowledgment, type AdmissionRosterEntry } from "./admission-receipt";
import type { JoinIntent } from "./join-intent";
import type { NodeIdentity } from "./node-identity";

const MAX_TTL_MS = 10 * 60_000;
const id = z.uuid();
const hex = z.string().regex(/^[a-f0-9]{64}$/);
const randomValue = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const publicKey = z.string().regex(/^[A-Za-z0-9_-]{59}$/);
const signature = z.string().regex(/^[A-Za-z0-9_-]{86}$/);
const millis = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const scopeSchema = z.strictObject({
  clusterId: id,
  primaryNodeId: id,
  generation: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  primaryCertificatePin: hex,
});
const invitationSchema = z.strictObject({
  version: z.literal(1),
  id,
  scope: scopeSchema,
  challenge: randomValue,
  issuedAt: millis,
  expiresAt: millis,
}).refine(value => value.expiresAt > value.issuedAt && value.expiresAt - value.issuedAt <= MAX_TTL_MS);
/** Automated-setup offer from the joining node, bound into the signed claim
 * proof: where its pinned setup listener lives, and whether its admin
 * consented (at join time, elevated) to the primary finishing setup. */
const setupOfferSchema = z.strictObject({
  endpoint: z.strictObject({
    host: z.string().min(1).max(64),
    port: z.number().int().min(1).max(65535),
  }),
  autoSetup: z.boolean(),
});
export type HaSetupOffer = z.infer<typeof setupOfferSchema>;
const claimSchema = z.strictObject({
  invitationId: id,
  token: randomValue,
  nodeId: id,
  publicKey,
  signature,
  certificate: z.string().max(4096).optional(),
  setup: setupOfferSchema.optional(),
});
const pendingSchema = z.strictObject({
  invitationId: id,
  scope: scopeSchema,
  nodeId: id,
  publicKey,
  claimedAt: millis,
  certificate: z.string().max(4096).optional(),
  setup: setupOfferSchema.optional(),
});
const sessionSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("empty") }),
  z.strictObject({
    status: z.literal("issued"),
    invitation: invitationSchema,
    tokenDigest: hex,
  }),
  z.strictObject({ status: z.literal("pending"), peer: pendingSchema }),
]);

// Bounded records fit the local-record 64 KiB limit. Retired keys remain
// tombstoned; a later explicitly authorized compaction protocol is required
// before the safety cap can be raised or old tombstones removed.
const MAX_PEERS = 32;
const MAX_RETIRED = 128;
const bindingSchema = z.strictObject({ clusterId: id, localNodeId: id });
const certificateSchema = z.strictObject({
  nodeId: id, certificate: z.string().max(4096), pin: hex, publicKey,
});
const grantSchema = z.strictObject({
  status: z.enum(["staged", "active"]),
  invitationId: id,
  peer: certificateSchema,
  sourceGeneration: scopeSchema.shape.generation.max(Number.MAX_SAFE_INTEGER - 1),
  sourceMembership: hex,
  // Older and received-roster grants have no local revision anchor.
  sourceRevision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER - 1).optional(),
  preflightPlanDigest: hex,
  preflightMeasurementDigest: hex,
  admissionAcknowledged: z.boolean(),
});
const retiredSchema = z.strictObject({
  invitationId: id, nodeId: id, pin: hex, publicKey,
});
const ledgerSchema = z.strictObject({
  version: z.literal(1),
  binding: bindingSchema.nullable(),
  session: sessionSchema,
  grants: z.array(grantSchema).max(MAX_PEERS),
  retired: z.array(retiredSchema).max(MAX_RETIRED),
}).superRefine((ledger, ctx) => {
  const invalid = () => ctx.addIssue({ code: "custom", message: "Inconsistent pairing ledger" });
  if (!ledger.binding) {
    if (ledger.session.status !== "empty" || ledger.grants.length || ledger.retired.length) invalid();
    return;
  }
  const scope = ledger.session.status === "issued" ? ledger.session.invitation.scope :
    ledger.session.status === "pending" ? ledger.session.peer.scope : null;
  if (scope && (scope.clusterId !== ledger.binding.clusterId || scope.primaryNodeId !== ledger.binding.localNodeId)) invalid();
  const entries = [...ledger.grants.map(grant => ({
    invitationId: grant.invitationId, ...grant.peer,
  })), ...ledger.retired];
  if (new Set(entries.map(entry => entry.invitationId)).size !== entries.length ||
      new Set(entries.map(entry => entry.pin)).size !== entries.length ||
      new Set(entries.map(entry => entry.publicKey)).size !== entries.length ||
      new Set(ledger.grants.map(grant => grant.peer.nodeId)).size !== ledger.grants.length ||
      entries.some(entry => entry.nodeId === ledger.binding!.localNodeId) ||
      ledger.grants.filter(grant => !grant.admissionAcknowledged).length > 1 ||
      ledger.grants.some(grant => grant.status === "staged" && grant.admissionAcknowledged) ||
      ledger.retired.length + ledger.grants.length > MAX_RETIRED ||
      (ledger.grants.some(grant => !grant.admissionAcknowledged) && ledger.session.status !== "empty")) invalid();
});

export type PairingScope = z.infer<typeof scopeSchema>;
export type PairingInvitation = z.infer<typeof invitationSchema>;
export type PendingPeer = z.infer<typeof pendingSchema>;
type Ledger = z.infer<typeof ledgerSchema>;
export type PeerGrant = z.infer<typeof grantSchema>;

function invalid(): never {
  throw new ClusterStateError("invalid");
}
function conflict(): never {
  throw new ClusterStateError("conflict");
}
function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) invalid();
  return result.data;
}
export function parsePairingInvitation(input: unknown): PairingInvitation {
  return parse(invitationSchema, input);
}

function decode(value: string, bytes: number): Buffer {
  const decoded = Buffer.from(value, "base64url");
  if (decoded.length !== bytes || decoded.toString("base64url") !== value) invalid();
  return decoded;
}
function digest(value: Buffer): Buffer {
  return createHash("sha256").update(value).digest();
}
function sameScope(a: PairingScope, b: PairingScope): boolean {
  return a.clusterId === b.clusterId && a.primaryNodeId === b.primaryNodeId &&
    a.generation === b.generation && a.primaryCertificatePin === b.primaryCertificatePin;
}

function empty(): Ledger {
  return { version: 1, binding: null, session: { status: "empty" }, grants: [], retired: [] };
}
function bindingFor(scope: PairingScope) {
  return { clusterId: scope.clusterId, localNodeId: scope.primaryNodeId };
}
function matchesBinding(ledger: Ledger, state: ClusterState): boolean {
  return ledger.binding?.clusterId === state.membership?.clusterId && ledger.binding?.localNodeId === state.nodeId;
}
function primaryScope(state: ClusterState, pin: string): PairingScope {
  if (state.role !== "primary" || !state.membership || state.operation) return conflict();
  return parse(scopeSchema, {
    clusterId: state.membership.clusterId, primaryNodeId: state.nodeId,
    generation: state.membership.generation, primaryCertificatePin: pin,
  });
}
function membershipDigest(members: readonly string[]): string {
  return digest(Buffer.from(JSON.stringify([...members].sort()), "utf8")).toString("hex");
}

/** Fixed, versioned transcript: binds the proof to exactly one invitation,
 * cluster generation, primary TLS pin and prospective peer identity/key.
 * The token is sent separately over the pinned bootstrap TLS connection. */
export function pairingProofPayload(
  invitationInput: unknown, nodeId: string, key: string, setup?: HaSetupOffer,
): Buffer {
  const invitation = parse(invitationSchema, invitationInput);
  parse(id, nodeId);
  parse(publicKey, key);
  decode(key, 44);
  const offer = setup ? parse(setupOfferSchema, setup) : null;
  return Buffer.from(JSON.stringify([
    "homeio/ha/pairing-proof/v1", invitation.id, invitation.scope.clusterId,
    invitation.scope.primaryNodeId, invitation.scope.generation,
    invitation.scope.primaryCertificatePin, invitation.challenge,
    invitation.issuedAt, invitation.expiresAt, nodeId, key,
    // The setup endpoint + auto-setup consent are signed too: neither can be
    // swapped in transit to redirect setup or fabricate consent.
    offer ? [offer.endpoint.host, offer.endpoint.port, offer.autoSetup] : null,
  ]), "utf8");
}

function validProof(invitation: PairingInvitation, claim: z.infer<typeof claimSchema>): boolean {
  try {
    const der = decode(claim.publicKey, 44);
    const key = createPublicKey({ key: der, format: "der", type: "spki" });
    if (key.asymmetricKeyType !== "ed25519" ||
        !key.export({ format: "der", type: "spki" }).equals(der)) return false;
    return verify(null, pairingProofPayload(invitation, claim.nodeId, claim.publicKey, claim.setup), key,
      decode(claim.signature, 64));
  } catch {
    return false;
  }
}

/** Internal local-admin primitive, one invitation/provisional peer at a time.
 * Caller must authorize the current primary and validate the actual TLS peer.
 * This ledger does not admit membership, expose routes, or enable workloads.
 * Its directory must be private, host-local and excluded from backups. */
export class PairingStore {
  private readonly record: LocalRecordStore<Ledger>;

  constructor(directory: string) {
    this.record = new LocalRecordStore(directory, "pairing.json", input => parse(ledgerSchema, input));
  }

  /** Explicit fresh initialization only. Never initialize on a request. */
  async initialize(): Promise<void> {
    await this.record.initialize(empty);
  }

  async issue(scopeInput: unknown, ttlMs = MAX_TTL_MS): Promise<{ invitation: PairingInvitation; token: string }> {
    const scope = parse(scopeSchema, scopeInput);
    if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0 || ttlMs > MAX_TTL_MS) invalid();
    const token = randomBytes(32).toString("base64url");
    const issuedAt = Date.now();
    const invitation = parse(invitationSchema, {
      version: 1, id: randomUUID(), scope, challenge: randomBytes(32).toString("base64url"),
      issuedAt, expiresAt: issuedAt + ttlMs,
    });
    await this.record.update(previous => {
      const binding = bindingFor(scope);
      if (previous.binding && (previous.binding.clusterId !== binding.clusterId ||
          previous.binding.localNodeId !== binding.localNodeId)) conflict();
      const session = previous.session;
      if (previous.grants.length >= MAX_PEERS || previous.retired.length + previous.grants.length >= MAX_RETIRED ||
          previous.grants.some(grant => !grant.admissionAcknowledged) ||
          session.status === "pending" || (session.status === "issued" &&
          (issuedAt < session.invitation.issuedAt || issuedAt < session.invitation.expiresAt))) conflict();
      return { ...previous, binding, session: { status: "issued", invitation, tokenDigest: digest(decode(token, 32)).toString("hex") } };
    });
    return { invitation, token };
  }

  /** Verify token and proof inside the durable single-writer transition. */
  async claim(scopeInput: unknown, input: unknown): Promise<PendingPeer> {
    const scope = parse(scopeSchema, scopeInput);
    const claim = parse(claimSchema, input);
    const presented = digest(decode(claim.token, 32));
    const next = await this.record.update(previous => {
      if (previous.session.status !== "issued") conflict();
      const { invitation, tokenDigest } = previous.session;
      const now = Date.now();
      if (!sameScope(invitation.scope, scope) || claim.invitationId !== invitation.id ||
          claim.nodeId === scope.primaryNodeId || now < invitation.issuedAt || now >= invitation.expiresAt ||
          !timingSafeEqual(presented, Buffer.from(tokenDigest, "hex")) ||
          !validProof(invitation, claim)) conflict();
      if (claim.certificate && inspectPeerCertificate(claim.certificate, claim.nodeId).publicKey !== claim.publicKey) conflict();
      return {
        ...previous, session: { status: "pending", peer: {
          invitationId: invitation.id, scope, nodeId: claim.nodeId, publicKey: claim.publicKey, claimedAt: now, ...(claim.certificate ? { certificate: claim.certificate } : {}),
          ...(claim.setup ? { setup: claim.setup } : {}),
        } },
      };
    });
    if (next.session.status !== "pending") return conflict();
    return next.session.peer;
  }

  /** Display-only snapshot; do not expose the invitation challenge/token digest. */
  async enrollmentStatus(scopeInput: unknown): Promise<HaEnrollmentStatus> {
    const scope = parse(scopeSchema, scopeInput);
    const current = (await this.record.load()).session;
    if (current.status === "empty") return { status: "none" };
    if (current.status === "issued") {
      if (!sameScope(scope, current.invitation.scope)) conflict();
      return Date.now() >= current.invitation.expiresAt ? { status: "none" }
        : { status: "issued", invitationId: current.invitation.id, expiresAt: current.invitation.expiresAt };
    }
    if (!sameScope(scope, current.peer.scope)) conflict();
    return { status: "pending", nodeId: current.peer.nodeId,
      certificatePin: current.peer.certificate ? inspectPeerCertificate(current.peer.certificate, current.peer.nodeId).pin : "",
      autoSetup: current.peer.setup?.autoSetup === true,
      ...(current.peer.setup ? { setupPort: current.peer.setup.endpoint.port } : {}) };
  }

  /** Record automated-setup consent + endpoint for the exact pending peer.
   * The caller (primary service) may only invoke this AFTER a successful
   * setup "prepare" over pinned mTLS to that endpoint — the standby's
   * listener serves prepare only when its local admin granted consent for
   * this invitation, so a successful prepare is the proof of consent;
   * this method never fabricates it from the primary admin's say-so.
   * Scope, invitation and node must match the pending record exactly. */
  async recordSetupConsent(
    scopeInput: unknown, invitationId: string, nodeId: string, endpoint: unknown,
  ): Promise<PendingPeer> {
    const scope = parse(scopeSchema, scopeInput);
    parse(id, invitationId);
    parse(id, nodeId);
    const setup = parse(setupOfferSchema, { endpoint, autoSetup: true });
    const next = await this.record.update(previous => {
      const session = previous.session;
      if (session.status !== "pending" ||
          session.peer.invitationId !== invitationId ||
          session.peer.nodeId !== nodeId ||
          !sameScope(session.peer.scope, scope)) conflict();
      return { ...previous, session: { status: "pending", peer: { ...session.peer, setup } } };
    });
    if (next.session.status !== "pending") return conflict();
    return next.session.peer;
  }

  async pending(scopeInput: unknown): Promise<PendingPeer | null> {
    const scope = parse(scopeSchema, scopeInput);
    const current = (await this.record.load()).session;
    if (current.status !== "pending") return null;
    if (!sameScope(scope, current.peer.scope)) conflict();
    return current.peer;
  }

  /** Cancel only an unused code. A racing claim must never be discarded. */
  async cancelUnclaimed(scopeInput: unknown, invitationId: string): Promise<void> {
    const scope = parse(scopeSchema, scopeInput);
    parse(id, invitationId);
    await this.record.update(previous => {
      const session = previous.session;
      if (session.status !== "issued" || session.invitation.id !== invitationId ||
          !sameScope(session.invitation.scope, scope)) conflict();
      return { ...previous, session: { status: "empty" } };
    });
  }

  /** Cancel an exact invitation or reject its provisional peer. A late request
   * cannot clear a newer invitation. An authenticated local admin is required. */
  async cancel(scopeInput: unknown, invitationId: string): Promise<void> {
    const scope = parse(scopeSchema, scopeInput);
    parse(id, invitationId);
    await this.record.update(previous => {
      const session = previous.session;
      if (session.status === "empty") conflict();
      const active = session.status === "issued" ? session.invitation : {
        id: session.peer.invitationId, scope: session.peer.scope,
      };
      if (active.id !== invitationId || !sameScope(active.scope, scope)) conflict();
      return { ...previous, session: { status: "empty" } };
    });
  }

  /** Called only by the authenticated local-admin approval workflow AFTER
   * compatibility preflight. Consume the exact pending proof and stage its
   * certificate atomically. Staging never grants operational access. */
  async stageApproval(stateInput: unknown, primaryPin: string, invitationId: string, certificate: unknown, evidence: unknown): Promise<PeerGrant> {
    const state = parseClusterState(stateInput);
    const scope = primaryScope(state, primaryPin);
    parse(id, invitationId);
    const next = await this.record.update(previous => {
      const session = previous.session;
      if (!matchesBinding(previous, state) || session.status !== "pending" ||
          session.peer.invitationId !== invitationId || !sameScope(session.peer.scope, scope) ||
          state.membership!.members.includes(session.peer.nodeId) ||
          scope.generation >= Number.MAX_SAFE_INTEGER || state.revision >= Number.MAX_SAFE_INTEGER || previous.grants.length >= MAX_PEERS ||
          previous.retired.length + previous.grants.length >= MAX_RETIRED ||
          previous.grants.some(grant => grant.status === "staged")) conflict();
      if (session.peer.certificate && session.peer.certificate !== certificate) conflict();
      const peer = bindPairedCertificate(session.peer, certificate);
      if (previous.grants.some(grant => grant.peer.nodeId === peer.nodeId ||
          grant.peer.pin === peer.pin || grant.peer.publicKey === peer.publicKey) ||
          previous.retired.some(entry => entry.pin === peer.pin || entry.publicKey === peer.publicKey)) conflict();
      const approval = verifyPreflightApproval(evidence, {
        invitationId, clusterId: scope.clusterId, primaryNodeId: scope.primaryNodeId,
        generation: scope.generation, targetNodeId: peer.nodeId,
      });
      const grant: PeerGrant = {
        status: "staged", invitationId, peer, sourceGeneration: scope.generation,
        sourceMembership: membershipDigest(state.membership!.members), sourceRevision: state.revision,
        preflightPlanDigest: approval.planDigest, preflightMeasurementDigest: approval.measurementDigest, admissionAcknowledged: false,
      };
      return { ...previous, session: { status: "empty" }, grants: [...previous.grants, grant] };
    });
    return next.grants.find(grant => grant.invitationId === invitationId) ?? conflict();
  }

  /** Recover only the exact staged local decision, never infer an admission
   * from membership alone. Legacy staged grants without a revision anchor
   * require explicit reconciliation. */
  async admissionProgress(stateInput: unknown, invitationId: string): Promise<PeerGrant | null> {
    const state = parseClusterState(stateInput);
    parse(id, invitationId);
    const ledger = await this.record.load();
    const grant = ledger.grants.find(item => item.invitationId === invitationId);
    if (!grant) return null;
    if (!matchesBinding(ledger, state) || state.role !== "primary" || state.operation ||
        !state.membership || grant.admissionAcknowledged || grant.sourceRevision === undefined) conflict();
    const { generation, members } = state.membership;
    const before = grant.status === "staged" && state.revision === grant.sourceRevision &&
      generation === grant.sourceGeneration && !members.includes(grant.peer.nodeId) &&
      membershipDigest(members) === grant.sourceMembership;
    const after = state.revision === grant.sourceRevision + 1 &&
      generation === grant.sourceGeneration + 1 && members.includes(grant.peer.nodeId) &&
      membershipDigest(members.filter(member => member !== grant.peer.nodeId)) === grant.sourceMembership;
    if (!before && !after) conflict();
    return grant;
  }

  /** Complete only after exactly this single peer was admitted in the next
   * durable membership generation. Any crash before this step denies access.
   * No write to cluster membership is performed by these primitives. */
  async activateApproved(stateInput: unknown, invitationId: string, evidence: unknown): Promise<void> {
    const state = parseClusterState(stateInput);
    parse(id, invitationId);
    await this.record.update(previous => {
      const grant = previous.grants.find(item => item.invitationId === invitationId);
      if (!matchesBinding(previous, state) || state.role !== "primary" || state.operation ||
          !state.membership || !grant || grant.status !== "staged" ||
          state.membership.generation !== grant.sourceGeneration + 1 ||
          (grant.sourceRevision !== undefined && state.revision !== grant.sourceRevision + 1) ||
          !state.membership.members.includes(grant.peer.nodeId) ||
          membershipDigest(state.membership.members.filter(member => member !== grant.peer.nodeId)) !== grant.sourceMembership) conflict();
      inspectPeerCertificate(grant.peer.certificate, grant.peer.nodeId);
      const approval = verifyPreflightApproval(evidence, {
        invitationId, clusterId: state.membership.clusterId, primaryNodeId: state.nodeId,
        generation: grant.sourceGeneration, targetNodeId: grant.peer.nodeId,
      });
      if (approval.planDigest !== grant.preflightPlanDigest) conflict();
      return { ...previous, grants: previous.grants.map(item =>
        item.invitationId === invitationId ? { ...item, status: "active", preflightMeasurementDigest: approval.measurementDigest } : item) };
    });
  }

  /** Snapshot exact active admission and complete current roster for a signed
   * receipt. Missing/revoked members or a newer generation require explicit
   * reconciliation, not an incomplete roster or a reconstructed decision. */
  async admissionSnapshot(stateInput: unknown, invitationId: string): Promise<{ grant: PeerGrant; roster: AdmissionRosterEntry[] }> {
    const state = parseClusterState(stateInput);
    const current = await this.record.load();
    const grant = current.grants.find(item => item.invitationId === invitationId);
    if (!matchesBinding(current, state) || state.role !== "primary" || state.operation ||
        !state.membership || !grant || grant.status !== "active" ||
        state.membership.generation !== grant.sourceGeneration + 1 ||
        !state.membership.members.includes(grant.peer.nodeId) ||
        membershipDigest(state.membership.members.filter(member => member !== grant.peer.nodeId)) !== grant.sourceMembership) conflict();
    const roster = state.membership.members.filter(member => member !== state.nodeId).map(member => {
      const entry = current.grants.find(item => item.status === "active" && item.peer.nodeId === member &&
        item.sourceGeneration < state.membership!.generation);
      if (!entry) return conflict();
      const peer = inspectPeerCertificate(entry.peer.certificate, member);
      if (peer.pin !== entry.peer.pin || peer.publicKey !== entry.peer.publicKey) conflict();
      return { grantId: entry.invitationId, ...peer };
    });
    return { grant, roster };
  }

  /** Install only an exact signed roster after the receiving host has recorded
   * the identical standby membership. Native startup guard/isolation must
   * already be enforced by the future coordinator. Never overwrites an
   * existing altered or revoked ledger. */
  async installReceivedTrust(receipt: unknown, intent: JoinIntent, local: NodeIdentity, stateInput: unknown): Promise<void> {
    const state = parseClusterState(stateInput);
    if (state.role !== "standby" || intent.status !== "admission-received" || !intent.receipt) conflict();
    const verified = verifyAdmissionReceipt(receipt, intent, local, state);
    if (JSON.stringify(verified.receipt) !== JSON.stringify(intent.receipt)) conflict();
    const payload = verified.receipt.payload;
    const grants: PeerGrant[] = verified.roster.filter(entry => entry.nodeId !== state.nodeId).map(entry => ({
      status: "active", invitationId: entry.grantId, peer: {
        nodeId: entry.nodeId, pin: entry.pin, certificate: entry.certificate, publicKey: entry.publicKey,
      }, sourceGeneration: payload.sourceGeneration, sourceMembership: payload.sourceMembership,
      preflightPlanDigest: payload.preflightPlanDigest, preflightMeasurementDigest: payload.preflightMeasurementDigest, admissionAcknowledged: true,
    }));
    const binding = { clusterId: payload.clusterId, localNodeId: state.nodeId };
    await this.record.update(previous => {
      if (previous.binding) {
        if (previous.binding.clusterId !== binding.clusterId || previous.binding.localNodeId !== binding.localNodeId ||
            previous.retired.length || previous.session.status !== "empty" ||
            !isDeepStrictEqual(previous.grants, grants)) conflict();
        return previous;
      }
      return { ...previous, binding, grants };
    });
  }

  /** Do not issue further invitations until the prior admitted standby has
   * acknowledged the signed receipt, or its trust has been explicitly revoked.
   * This does not authorize protected workload writes. */
  async acknowledgeAdmission(stateInput: unknown, local: NodeIdentity, receipt: unknown, acknowledgment: unknown, invitationId: string): Promise<void> {
    const state = parseClusterState(stateInput);
    await this.record.update(previous => {
      const grant = previous.grants.find(item => item.invitationId === invitationId);
      if (!matchesBinding(previous, state) || !grant || grant.status !== "active") conflict();
      verifyAdmissionAcknowledgment(receipt, acknowledgment, local, state, grant);
      return { ...previous, grants: previous.grants.map(item =>
        item.invitationId === invitationId ? { ...item, admissionAcknowledged: true } : item) };
    });
  }

  /** Explicit local-admin revocation removes staged/active trust even while
   * membership still contains the node. Exact grant ID and pin prevent a late
   * request revoking a different credential. No implicit membership removal. */
  async revoke(stateInput: unknown, invitationId: string, pin: string): Promise<void> {
    const state = parseClusterState(stateInput);
    parse(id, invitationId);
    parse(hex, pin);
    await this.record.update(previous => {
      if (!matchesBinding(previous, state)) conflict();
      const grant = previous.grants.find(item => item.invitationId === invitationId && item.peer.pin === pin);
      if (!grant || previous.retired.length >= MAX_RETIRED) conflict();
      const { nodeId, publicKey } = grant.peer;
      return { ...previous,
        grants: previous.grants.filter(item => item.invitationId !== invitationId),
        retired: [...previous.retired, { invitationId, nodeId, publicKey, pin }],
      };
    });
  }

  /** Revoke every grant for a member being removed by the local admin. */
  async revokeMember(stateInput: unknown, peerNodeId: string): Promise<boolean> {
    const state = parseClusterState(stateInput);
    parse(id, peerNodeId);
    let revoked = false;
    await this.record.update(previous => {
      if (!matchesBinding(previous, state)) conflict();
      const grants = previous.grants.filter(item => item.peer.nodeId === peerNodeId);
      if (!grants.length) return previous;
      if (previous.retired.length + grants.length > MAX_RETIRED) conflict();
      revoked = true;
      return { ...previous,
        grants: previous.grants.filter(item => item.peer.nodeId !== peerNodeId),
        retired: [...previous.retired, ...grants.map(grant => ({
          invitationId: grant.invitationId, nodeId: grant.peer.nodeId,
          publicKey: grant.peer.publicKey, pin: grant.peer.pin,
        }))],
      };
    });
    return revoked;
  }

  /** Supply a freshly read, validated local membership on each authorization.
   * Neither provisional nor revoked peers are ever included. This is not role
   * authorization and does not replace the independent ownership/boot guard. */
  async activeTrust(stateInput: unknown, purpose: "operational" | "handoff" = "operational"): Promise<PeerCertificate[]> {
    const state = parseClusterState(stateInput);
    const current = await this.record.load();
    return this.trustFromLedger(state, current, purpose);
  }

  /** Lock-free snapshot variant for session-continuity verification on
   * ordinary authenticated requests; same checks as activeTrust. */
  async activeTrustSnapshot(stateInput: unknown): Promise<PeerCertificate[]> {
    const state = parseClusterState(stateInput);
    const current = await this.record.loadSnapshot();
    return this.trustFromLedger(state, current, "operational");
  }

  private trustFromLedger(state: ClusterState, current: z.infer<typeof ledgerSchema>,
    purpose: "operational" | "handoff"): PeerCertificate[] {
    // Quarantined trust is stage- and purpose-scoped, never blanket:
    // - handoff purpose: only with no operation or a checkpointed operation
    //   (the signed grant exchange); an isolated source must first record
    //   the checkpoint digest, so handoff trust stays closed there.
    // - operational purpose: only while isolated (authenticated
    //   checkpoint-status exchange that completes post-isolation resume)
    //   or committed (reverse replication / status for a quarantined
    //   former primary). Checkpointed quarantine is handoff-only.
    // This does not open any workload or ordinary RPC access; callers
    // still enforce their own role/scope checks.
    const handoffQuarantine = purpose === "handoff" && state.role === "quarantined" &&
      (state.operation === null || state.operation.stage === "checkpointed");
    const operationalQuarantine = purpose === "operational" &&
      state.role === "quarantined" &&
      (state.operation?.stage === "isolated" || state.operation?.stage === "committed");
    if (!matchesBinding(current, state) || !state.membership ||
        (state.role !== "primary" && state.role !== "standby" &&
         !handoffQuarantine && !operationalQuarantine)) conflict();
    const cluster = state.membership;
    return current.grants.flatMap(grant => {
      if (grant.status !== "active" || cluster.generation <= grant.sourceGeneration ||
          !cluster.members.includes(grant.peer.nodeId)) return [];
      try {
        const peer = inspectPeerCertificate(grant.peer.certificate, grant.peer.nodeId);
        return peer.pin === grant.peer.pin && peer.publicKey === grant.peer.publicKey ? [peer] : [];
      } catch { return []; }
    });
  }
}
