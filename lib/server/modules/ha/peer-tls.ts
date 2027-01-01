import "server-only";

import { createHash, timingSafeEqual } from "node:crypto";
import { checkServerIdentity, type ConnectionOptions, type TLSSocket, type TlsOptions } from "node:tls";
import { inspectPeerCertificate, nodeTlsName, type NodeIdentity, type PeerCertificate } from "./node-identity";
import { ClusterStateError } from "./state";

function conflict(): never {
  throw new ClusterStateError("conflict");
}

function checked(peer: PeerCertificate): PeerCertificate {
  const cert = inspectPeerCertificate(peer.certificate, peer.nodeId);
  if (cert.pin !== peer.pin || cert.publicKey !== peer.publicKey) conflict();
  return cert;
}

function matchesPin(raw: Buffer, pin: string): boolean {
  return /^[a-f0-9]{64}$/.test(pin) &&
    timingSafeEqual(createHash("sha256").update(raw).digest(), Buffer.from(pin, "hex"));
}

/** Operational client options. The caller connects to a separately vetted
 * private IP; the synthetic TLS name binds identity independently of routing.
 * The trust record must be approved and current, never supplied by a request. */
export function peerClientOptions(local: NodeIdentity, trusted: PeerCertificate): ConnectionOptions {
  const peer = checked(trusted);
  if (local.nodeId === peer.nodeId) conflict();
  const expectedName = nodeTlsName(peer.nodeId);
  return {
    key: local.privateKey, cert: local.certificate, ca: peer.certificate,
    minVersion: "TLSv1.3", rejectUnauthorized: true, servername: expectedName,
    checkServerIdentity(host, certificate) {
      if (host !== expectedName || !matchesPin(certificate.raw, peer.pin)) {
        return new ClusterStateError("conflict");
      }
      return checkServerIdentity(expectedName, certificate);
    },
  };
}

/** Explicit per-peer trust, not the system CA set. No listener is opened here.
 * Refuse empty/duplicate trust sets; reconfigure the listening TLS context
 * when enrollment changes, and still check authorization on every operation. */
export function peerServerOptions(local: NodeIdentity, trusted: readonly PeerCertificate[]): TlsOptions {
  if (trusted.length === 0) conflict();
  const ids = new Set<string>();
  const pins = new Set<string>();
  const certificates = trusted.map(record => {
    const peer = checked(record);
    if (peer.nodeId === local.nodeId || ids.has(peer.nodeId) || pins.has(peer.pin)) conflict();
    ids.add(peer.nodeId);
    pins.add(peer.pin);
    return peer.certificate;
  });
  return {
    key: local.privateKey, cert: local.certificate, ca: certificates,
    minVersion: "TLSv1.3", rejectUnauthorized: true, requestCert: true,
  };
}

/** A successful handshake alone is not authorization. Check the actual peer
 * certificate against the current durable allowlist for EACH operation. The
 * caller must also check live cluster membership, generation and role scope.
 * Missing or revoked trust (including an already established socket) fails. */
export function authenticatedPeer(socket: TLSSocket, currentTrust: readonly PeerCertificate[]): PeerCertificate {
  if (!socket.authorized || socket.destroyed) conflict();
  const cert = socket.getPeerX509Certificate();
  if (!cert) return conflict();
  const matches = currentTrust.filter(peer => matchesPin(cert.raw, peer.pin));
  if (matches.length !== 1) conflict();
  const peer = checked(matches[0]);
  if (cert.toString() !== peer.certificate) conflict();
  return peer;
}
