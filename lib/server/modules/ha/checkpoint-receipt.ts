import "server-only";

import { createHash, sign, verify, X509Certificate } from "node:crypto";
import { z } from "zod";
import { checkpointSetSchema, type CheckpointSet } from "./checkpoint-set";
import { inspectPeerCertificate, type PeerCertificate } from "./node-identity";
import { readOperationalContext, type OperationalStatusContext } from "./operational-status";
import { checkpointOperationAllowed, ClusterStateError, replicaTargetAllowed } from "./state";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const millis = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const RECEIPT_MS = 5 * 60_000;
const payloadSchema = z.strictObject({
  version: z.literal(1),
  set: checkpointSetSchema,
  sourcePin: digest,
  targetPin: digest,
  issuedAt: millis,
  expiresAt: millis,
});
const receiptSchema = z.strictObject({
  payload: payloadSchema,
  signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
});
const expectedSchema = z.strictObject({
  planDigest: digest,
  previousCheckpointDigest: digest.nullable(),
  // May only be loaded from the receiver's matching durable pending journal.
  // A peer or HTTP caller must never supply this value to bypass expiration.
  resumeReceiptDigest: digest.optional(),
});
export type CheckpointReceipt = z.infer<typeof receiptSchema>;

function conflict(reason = "checkpoint-receipt-mismatch", detail?: string): never {
  throw new ClusterStateError("conflict", reason, detail);
}
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new ClusterStateError("invalid");
  return result.data;
}
function signedBytes(payload: CheckpointReceipt["payload"]) {
  return Buffer.from(JSON.stringify(["homeio-ha-checkpoint-receipt-v1", payload]), "utf8");
}
function receiptDigest(receipt: CheckpointReceipt) {
  return createHash("sha256").update(signedBytes(receipt.payload)).update(Buffer.from(receipt.signature, "ascii")).digest("hex");
}
function trustedPeer(trust: PeerCertificate[], nodeId: string) {
  const matches = trust.filter(peer => peer.nodeId === nodeId);
  if (matches.length !== 1) conflict();
  const peer = matches[0];
  const inspected = inspectPeerCertificate(peer.certificate, nodeId);
  if (inspected.pin !== peer.pin || inspected.publicKey !== peer.publicKey) conflict();
  return inspected;
}
function validSignature(receipt: CheckpointReceipt, cert: PeerCertificate) {
  const signature = Buffer.from(receipt.signature, "base64url");
  return signature.length === 64 && signature.toString("base64url") === receipt.signature &&
    verify(null, signedBytes(receipt.payload), new X509Certificate(cert.certificate).publicKey, signature);
}
function checkLifetime(payload: CheckpointReceipt["payload"], allowExpired: boolean) {
  const now = Date.now();
  if (payload.issuedAt > now + 30_000 || payload.expiresAt <= payload.issuedAt ||
      payload.expiresAt - payload.issuedAt > RECEIPT_MS || (!allowExpired && now >= payload.expiresAt)) {
    conflict("checkpoint-receipt-mismatch", "the signed copy receipt expired before the copy finished; check both computers' clocks and copy again");
  }
}

/** Ordinary replica checkpoint signing only. The caller must prove actual
 * primary ownership, consistent source capture and the locally approved plan.
 * No receipt grants ownership, restores a DB, or authorizes manual promotion.
 * Handoff after source quarantine requires a separate transfer protocol. */
export async function createCheckpointReceipt(
  context: OperationalStatusContext,
  setInput: CheckpointSet,
  approvedPlanDigest: string,
): Promise<CheckpointReceipt> {
  const set = parse(checkpointSetSchema, setInput);
  const plan = parse(digest, approvedPlanDigest);
  const { state, trust } = await readOperationalContext(context);
  const scope = set.scope;
  if (scope.planDigest !== plan) conflict("plan-digest-mismatch", "the copy was captured under a different saved setup than this computer approved");
  if (state.role !== "primary" || !checkpointOperationAllowed(state, scope.sourceNodeId, scope.targetNodeId) || state.nodeId !== scope.sourceNodeId ||
      state.membership.primaryNodeId !== state.nodeId || state.membership.clusterId !== scope.clusterId ||
      state.membership.generation !== scope.generation || !state.membership.members.includes(scope.targetNodeId)) {
    conflict("control-peer-mismatch", `role=${state.role} generation=${state.membership.generation} copyGeneration=${scope.generation}`);
  }
  const source = inspectPeerCertificate(context.local.certificate, state.nodeId);
  const target = trustedPeer(trust, scope.targetNodeId);
  const now = Date.now();
  const payload = parse(payloadSchema, {
    version: 1, set, sourcePin: source.pin, targetPin: target.pin, issuedAt: now, expiresAt: now + RECEIPT_MS,
  });
  const receipt = { payload, signature: sign(null, signedBytes(payload), context.local.privateKey).toString("base64url") };
  if (!validSignature(receipt, source)) conflict();
  return receipt;
}

/** Verify a source's exact signed set using current durable trust and matching
 * standby marker. Fresh receipt required for a new journal entry. A long sync
 * can resume the exact already-admitted receipt after expiry only with the
 * locally persisted receipt digest and fresh matching membership/trust.
 * Data bytes, full manifest, target capacity/layout, DB validation and
 * durable receiver journal still have to be checked independently. */
export async function verifyCheckpointReceipt(
  context: OperationalStatusContext,
  input: unknown,
  locallyExpected: z.infer<typeof expectedSchema>,
): Promise<{ set: CheckpointSet; sourceReceiptDigest: string }> {
  const receipt = parse(receiptSchema, input);
  const expected = parse(expectedSchema, locallyExpected);
  const payload = receipt.payload;
  const scope = payload.set.scope;
  const { state, trust } = await readOperationalContext(context);
  if (scope.planDigest !== expected.planDigest) {
    conflict("plan-digest-mismatch", "the main computer copied under a different saved setup (folders) than this computer has");
  }
  if (scope.previousCheckpointDigest !== expected.previousCheckpointDigest) {
    conflict("recipient-previous-checkpoint-mismatch");
  }
  if (!replicaTargetAllowed(state) || state.nodeId !== scope.targetNodeId ||
      state.membership.primaryNodeId !== scope.sourceNodeId || state.membership.clusterId !== scope.clusterId ||
      state.membership.generation !== scope.generation || !state.membership.members.includes(scope.sourceNodeId)) {
    conflict("control-peer-mismatch", `role=${state.role} generation=${state.membership.generation} copyGeneration=${scope.generation}`);
  }
  const source = trustedPeer(trust, scope.sourceNodeId);
  const target = inspectPeerCertificate(context.local.certificate, state.nodeId);
  if (source.pin !== payload.sourcePin || target.pin !== payload.targetPin || !validSignature(receipt, source)) {
    conflict("checkpoint-receipt-mismatch", "the signed copy receipt did not verify against the paired computers");
  }
  const sourceReceiptDigest = receiptDigest(receipt);
  if (expected.resumeReceiptDigest && expected.resumeReceiptDigest !== sourceReceiptDigest) {
    conflict("checkpoint-receipt-mismatch", "the resumed copy receipt differs from the one already admitted");
  }
  checkLifetime(payload, expected.resumeReceiptDigest !== undefined);
  return { set: payload.set, sourceReceiptDigest };
}
