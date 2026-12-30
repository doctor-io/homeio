import "server-only";

import { createCipheriv, createDecipheriv, createHash, createPublicKey, diffieHellman, generateKeyPairSync,
  hkdfSync, randomBytes, sign, verify, X509Certificate, type KeyObject } from "node:crypto";
import { z } from "zod";
import { checkpointScopeSchema, type CheckpointScope } from "./replica-manifest";
import { readOperationalContext, type OperationalStatusContext } from "./operational-status";
import { ClusterStateError } from "./state";

const MAX_SECRET_BYTES = 64 * 1024;
const OFFER_MS = 5 * 60_000;
const publicKeySchema = z.string().regex(/^[A-Za-z0-9_-]{59}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const signatureSchema = z.string().regex(/^[A-Za-z0-9_-]{86}$/);
const offerSchema = z.strictObject({
  scope: checkpointScopeSchema, publicKey: publicKeySchema,
  issuedAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  expiresAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  signature: signatureSchema,
});
const headerSchema = z.strictObject({ recipientOfferDigest: digest, sourcePublicKey: publicKeySchema });
const envelopeSchema = z.strictObject({
  nonce: z.string().regex(/^[A-Za-z0-9_-]{16}$/),
  ciphertext: z.string().regex(/^[A-Za-z0-9_-]+$/).max(Math.ceil(MAX_SECRET_BYTES / 3) * 4),
  tag: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
});
export type RecipientKeyOffer = z.infer<typeof offerSchema>;
export type SecretTransferHeader = z.infer<typeof headerSchema>;
export type SecretEnvelope = z.infer<typeof envelopeSchema>;
type RecipientSession = { offer: RecipientKeyOffer; privateKey: KeyObject };

function invalid(): never { throw new ClusterStateError("conflict"); }
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) invalid();
  return result.data;
}
function publicBytes(key: KeyObject) {
  return key.export({ type: "spki", format: "der" }).toString("base64url");
}
function publicKey(encoded: string) {
  const der = Buffer.from(encoded, "base64url");
  if (der.length !== 44 || der.toString("base64url") !== encoded) invalid();
  const key = createPublicKey({ key: der, type: "spki", format: "der" });
  if (key.asymmetricKeyType !== "x25519" || publicBytes(key) !== encoded) invalid();
  return key;
}
function payload(offer: Omit<RecipientKeyOffer, "signature">) {
  return Buffer.from(JSON.stringify(["homeio-ha-db-recipient-v1", offer.scope,
    offer.publicKey, offer.issuedAt, offer.expiresAt]));
}
function offerDigest(offer: RecipientKeyOffer) {
  return createHash("sha256").update(payload(offer)).update(offer.signature).digest("hex");
}
async function peerFor(context: OperationalStatusContext, scope: CheckpointScope, source: boolean) {
  const { state, trust } = await readOperationalContext(context);
  const local = source ? scope.sourceNodeId : scope.targetNodeId;
  const remote = source ? scope.targetNodeId : scope.sourceNodeId;
  if (state.role !== (source ? "primary" : "standby") || state.operation || state.nodeId !== local ||
      state.membership.clusterId !== scope.clusterId || state.membership.generation !== scope.generation ||
      state.membership.primaryNodeId !== scope.sourceNodeId || !state.membership.members.includes(remote)) invalid();
  const peers = trust.filter(peer => peer.nodeId === remote);
  if (peers.length !== 1) invalid();
  return peers[0];
}

/** Standby creates a checkpoint-specific ephemeral X25519 key offer signed
 * by its existing Ed25519 node identity. Private key is never serialized here.
 * A coordinator must hold/persist it securely for the pending checkpoint;
 * losing it requires a fresh checkpoint, never a plaintext fallback.
 */
export async function createRecipientKeyOffer(context: OperationalStatusContext, scopeInput: CheckpointScope): Promise<RecipientSession> {
  const scope = parse(checkpointScopeSchema, scopeInput);
  await peerFor(context, scope, false);
  const keys = generateKeyPairSync("x25519");
  const now = Date.now();
  const body = { scope, publicKey: publicBytes(keys.publicKey), issuedAt: now, expiresAt: now + OFFER_MS };
  const offer = parse(offerSchema, { ...body, signature: sign(null, payload(body), context.local.privateKey).toString("base64url") });
  return { offer, privateKey: keys.privateKey };
}

function derive(privateKey: KeyObject, remote: KeyObject, header: SecretTransferHeader, offer: RecipientKeyOffer) {
  const shared = diffieHellman({ privateKey, publicKey: remote });
  try {
    const salt = createHash("sha256").update(JSON.stringify(["homeio-ha-db-seal-v1", offer.scope, header])).digest();
    return Buffer.from(hkdfSync("sha256", shared, salt, "homeio database portable secret v1", 32));
  } finally { shared.fill(0); }
}
function aad(header: SecretTransferHeader, label: string) {
  if (!/^[a-zA-Z0-9:._-]{1,256}$/.test(label)) invalid();
  return Buffer.from(JSON.stringify(["homeio-ha-db-field-v1", header, label]));
}
function exactDecode(value: string, expected?: number) {
  const data = Buffer.from(value, "base64url");
  if ((expected !== undefined && data.length !== expected) || data.toString("base64url") !== value) invalid();
  return data;
}

/** Source accepts only a fresh target-signed key offer from current durable
 * membership. Ciphertexts bind the exact scope, recipient, sender ephemeral
 * key and per-record label. Only target can open them; no host key copy.
 */
export async function createSecretSealer(context: OperationalStatusContext, offerInput: unknown, expected: CheckpointScope) {
  try {
    const offer = parse(offerSchema, offerInput);
    if (JSON.stringify(offer.scope) !== JSON.stringify(parse(checkpointScopeSchema, expected))) invalid();
    const peer = await peerFor(context, offer.scope, true);
    const now = Date.now();
    if (offer.issuedAt > now + 30_000 || offer.expiresAt <= now || offer.expiresAt <= offer.issuedAt ||
        offer.expiresAt - offer.issuedAt > OFFER_MS ||
        !verify(null, payload(offer), new X509Certificate(peer.certificate).publicKey, exactDecode(offer.signature, 64))) invalid();
    const keys = generateKeyPairSync("x25519");
    const header = parse(headerSchema, { recipientOfferDigest: offerDigest(offer), sourcePublicKey: publicBytes(keys.publicKey) });
    const key = derive(keys.privateKey, publicKey(offer.publicKey), header, offer);
    let destroyed = false;
    return {
      header,
      seal(label: string, plaintext: string): SecretEnvelope {
        if (destroyed || typeof plaintext !== "string" || !plaintext.length || Buffer.byteLength(plaintext) > MAX_SECRET_BYTES) invalid();
        const nonce = randomBytes(12);
        const cipher = createCipheriv("aes-256-gcm", key, nonce);
        cipher.setAAD(aad(header, label));
        const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
        return { nonce: nonce.toString("base64url"), ciphertext: ciphertext.toString("base64url"), tag: cipher.getAuthTag().toString("base64url") };
      },
      destroy() { destroyed = true; key.fill(0); },
    };
  } catch { return invalid(); }
}

/** Target opens only a locally retained offer/key and a transfer header from
 * the fully verified source checkpoint. Authentication of the source header
 * is the signed checkpoint/manifest's responsibility. Does not grant restore
 * or activation permission. Expired offers may decrypt existing checkpoints
 * because they were admitted before capture; no new source offer is accepted.
 */
export async function createSecretOpener(context: OperationalStatusContext, session: RecipientSession, headerInput: unknown) {
  try {
    const offer = parse(offerSchema, session.offer);
    await peerFor(context, offer.scope, false);
    const header = parse(headerSchema, headerInput);
    if (header.recipientOfferDigest !== offerDigest(offer) ||
        publicBytes(createPublicKey(session.privateKey)) !== offer.publicKey ||
        !verify(null, payload(offer), new X509Certificate(context.local.certificate).publicKey, exactDecode(offer.signature, 64))) invalid();
    const key = derive(session.privateKey, publicKey(header.sourcePublicKey), header, offer);
    let destroyed = false;
    return {
      open(label: string, input: unknown): string {
        try {
          if (destroyed) invalid();
          const envelope = parse(envelopeSchema, input);
          const data = exactDecode(envelope.ciphertext);
          if (!data.length || data.length > MAX_SECRET_BYTES) invalid();
          const decipher = createDecipheriv("aes-256-gcm", key, exactDecode(envelope.nonce, 12));
          decipher.setAAD(aad(header, label));
          decipher.setAuthTag(exactDecode(envelope.tag, 16));
          const plain = Buffer.concat([decipher.update(data), decipher.final()]);
          try { return new TextDecoder("utf-8", { fatal: true }).decode(plain); }
          finally { plain.fill(0); }
        } catch { return invalid(); }
      },
      destroy() { destroyed = true; key.fill(0); },
    };
  } catch { return invalid(); }
}
