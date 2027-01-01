import "server-only";

import { createHash, createPrivateKey, generateKeyPairSync, randomUUID, X509Certificate } from "node:crypto";
import { open, rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { LocalRecordStore } from "./local-record";
import { ClusterStateError } from "./state";
import { createNodeLeafCertificate } from "@/lib/server/platform/node-certificate";
import type { PendingPeer } from "./pairing";

const nodeIdSchema = z.uuid().refine(value => value === value.toLowerCase());
const identitySchema = z.strictObject({
  version: z.literal(1),
  nodeId: nodeIdSchema,
  privateKey: z.string().max(2048),
  certificate: z.string().max(4096),
});
export type NodeIdentity = z.infer<typeof identitySchema>;

export type PeerCertificate = {
  nodeId: string;
  certificate: string;
  pin: string;
  publicKey: string;
};

function invalid(): never {
  throw new ClusterStateError("invalid");
}

export function nodeTlsName(nodeId: string): string {
  if (!nodeIdSchema.safeParse(nodeId).success) invalid();
  return `node-${nodeId}.homeio.invalid`;
}

/** Validate the narrow certificate profile used by Homeio's pinned trust.
 * A certificate passing these checks is not trusted until explicitly enrolled.
 * The synthetic DNS name is an identity, never a DNS lookup target. */
export function inspectPeerCertificate(value: unknown, nodeId: string): PeerCertificate {
  const hostname = nodeTlsName(nodeId);
  if (typeof value !== "string" || value.length > 4096) invalid();
  try {
    const certificate = new X509Certificate(value);
    const now = Date.now();
    const usage = certificate.keyUsage ?? [];
    if (certificate.toString() !== value || certificate.ca || certificate.subject !== certificate.issuer ||
        !certificate.verify(certificate.publicKey) || certificate.publicKey.asymmetricKeyType !== "ed25519" ||
        certificate.subjectAltName !== `DNS:${hostname}` ||
        !usage.includes("1.3.6.1.5.5.7.3.1") || !usage.includes("1.3.6.1.5.5.7.3.2") ||
        now < certificate.validFromDate.getTime() || now >= certificate.validToDate.getTime()) invalid();
    return {
      nodeId, certificate: value,
      pin: createHash("sha256").update(certificate.raw).digest("hex"),
      publicKey: certificate.publicKey.export({ format: "der", type: "spki" }).toString("base64url"),
    };
  } catch {
    return invalid();
  }
}

/** Bind the certificate to the key possession already proved in pairing.
 * This is still provisional: preflight, authorization and durable trust
 * enrollment must succeed before any operational channel accepts it. */
export function bindPairedCertificate(peer: PendingPeer, certificate: unknown): PeerCertificate {
  const inspected = inspectPeerCertificate(certificate, peer.nodeId);
  if (inspected.publicKey !== peer.publicKey) throw new ClusterStateError("conflict");
  return inspected;
}

function parseIdentity(input: unknown): NodeIdentity {
  const result = identitySchema.safeParse(input);
  if (!result.success) invalid();
  const identity = result.data;
  try {
    const key = createPrivateKey(identity.privateKey);
    if (key.asymmetricKeyType !== "ed25519" ||
        key.export({ format: "pem", type: "pkcs8" }) !== identity.privateKey) invalid();
    inspectPeerCertificate(identity.certificate, identity.nodeId);
    if (!new X509Certificate(identity.certificate).checkPrivateKey(key)) invalid();
    return identity;
  } catch {
    return invalid();
  }
}

/** OpenSSL is already installed by the native Homeio installer. The temporary
 * key is created inside the locked 0700 identity directory, never in /tmp.
 * A crash may leave it there with the lock; recovery must reconcile the record.
 * No shell, key in argv or raw subprocess error is exposed. */
async function makeCertificate(directory: string, nodeId: string, privateKey: string): Promise<string> {
  const hostname = nodeTlsName(nodeId);
  const path = join(directory, `.identity-${randomUUID()}.key`);
  const handle = await open(path, "wx", 0o600);
  try {
    try { await handle.writeFile(privateKey, "utf8"); }
    finally { await handle.close(); }
    try { return await createNodeLeafCertificate(path, hostname); }
    catch { throw new ClusterStateError("invalid"); }
  } finally {
    await rm(path, { force: true });
  }
}

/** Identity path is explicit, local-only and independent from replicated data.
 * Never call initialize as missing-key recovery or from an HTTP request. */
export class NodeIdentityStore {
  private readonly record: LocalRecordStore<NodeIdentity>;

  constructor(private readonly directory: string) {
    this.record = new LocalRecordStore(directory, "identity.json", parseIdentity);
  }

  async initialize(nodeId: string): Promise<NodeIdentity> {
    nodeTlsName(nodeId);
    const identity = await this.record.initialize(async () => {
      const pair = generateKeyPairSync("ed25519");
      const privateKey = pair.privateKey.export({ format: "pem", type: "pkcs8" }).toString();
      return { version: 1, nodeId, privateKey, certificate: await makeCertificate(this.directory, nodeId, privateKey) };
    });
    if (identity.nodeId !== nodeId) throw new ClusterStateError("conflict");
    return identity;
  }

  async load(nodeId: string): Promise<NodeIdentity> {
    nodeTlsName(nodeId);
    const identity = await this.record.load();
    if (identity.nodeId !== nodeId) throw new ClusterStateError("conflict");
    return identity;
  }

  /** Lock-free snapshot for session-continuity signing/verification.
   * Records publish by atomic rename, so this sees one complete identity. */
  async loadSnapshot(nodeId: string): Promise<NodeIdentity> {
    nodeTlsName(nodeId);
    const identity = await this.record.loadSnapshot();
    if (identity.nodeId !== nodeId) throw new ClusterStateError("conflict");
    return identity;
  }
}
