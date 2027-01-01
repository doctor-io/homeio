import "server-only";

import { sign, verify, X509Certificate } from "node:crypto";
import {
  buildHaSessionPayload,
  isSessionExpired,
  parseHaSessionToken,
} from "@/lib/shared/auth/session";
import { inspectPeerCertificate, NodeIdentityStore } from "./node-identity";
import { PairingStore } from "./pairing";
import { haEnabled, haPaths } from "./paths";
import { ClusterStateStore } from "./state-store";

/**
 * Seamless sign-in across a backup-computer switch, without copying any
 * node secret.
 *
 * The ordinary session cookie is HMAC-signed with this computer's own
 * AUTH_SESSION_SECRET, which is node-local by design (it also seals TOTP
 * and other secrets) and is never replicated. Alongside it, a clustered
 * computer issues a second cookie: the same session id and expiry, signed
 * with this computer's Ed25519 node identity. The paired computer already
 * pins that identity's certificate from pairing, so after a switch it can
 * verify the cookie itself. Session rows (id, user, expiry, lock state —
 * never user-agent/IP) travel sealed inside the verified checkpoint, so
 * the session the cookie names exists on the new main computer.
 *
 * Verification still requires the live session row: signing out, locking,
 * expiry and password-change revocation all keep working, because the row
 * is the authority and the signature only proves which paired computer
 * issued the cookie. Leaving/removing a computer revokes its trust grant,
 * so its cookies stop verifying here (within the short cache below).
 */

type Continuity = {
  nodeId: string;
  privateKey: string;
  /** nodeId -> certificate PEM for this computer and every trusted peer. */
  certificates: Map<string, string>;
};

const CACHE_MS = 5_000;
const globalCache = globalThis as typeof globalThis & {
  __homeioHaSessionContinuity?: { value: Continuity | null; expiresAt: number };
};

async function loadContinuity(): Promise<Continuity | null> {
  const cached = globalCache.__homeioHaSessionContinuity;
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  let value: Continuity | null = null;
  try {
    const paths = haEnabled() ? haPaths() : null;
    if (paths) {
      const state = await new ClusterStateStore(paths.state).loadSnapshot();
      if (state.membership && state.membership.members.includes(state.nodeId)) {
        const identity = await new NodeIdentityStore(paths.identity)
          .loadSnapshot(state.nodeId);
        const certificates = new Map<string, string>();
        certificates.set(
          state.nodeId,
          inspectPeerCertificate(identity.certificate, state.nodeId).certificate,
        );
        if (state.membership.members.length > 1) {
          const peers = await new PairingStore(paths.pairing)
            .activeTrustSnapshot(state);
          for (const peer of peers) certificates.set(peer.nodeId, peer.certificate);
        }
        value = { nodeId: state.nodeId, privateKey: identity.privateKey, certificates };
      }
    }
  } catch {
    // Not clustered yet, records not provisioned, or trust unavailable:
    // session continuity is simply off and the local cookie still works.
    value = null;
  }
  globalCache.__homeioHaSessionContinuity = { value, expiresAt: Date.now() + CACHE_MS };
  return value;
}

/** Test seam: forget the cached identity/trust snapshot. */
export function resetHaSessionContinuityCacheForTests() {
  delete globalCache.__homeioHaSessionContinuity;
}

/**
 * Mint the portable cookie for a session this computer just authenticated.
 * Returns null when this computer is not in a pair (standalone installs
 * keep exactly the old single-cookie behaviour).
 */
export async function issueHaSessionToken(
  sessionId: string,
  expiresAtEpochSeconds: number,
): Promise<string | null> {
  const continuity = await loadContinuity();
  if (!continuity) return null;
  const payload = buildHaSessionPayload(sessionId, expiresAtEpochSeconds, continuity.nodeId);
  const signature = sign(null, Buffer.from(payload, "utf8"), continuity.privateKey)
    .toString("base64url");
  return `${payload}.${signature}`;
}

/**
 * Verify a portable cookie issued by this computer or a currently trusted
 * paired computer. The caller must still load the session row.
 */
export async function verifyHaSessionToken(token: string | null | undefined) {
  if (!token) return null;
  const parsed = parseHaSessionToken(token);
  if (!parsed || isSessionExpired(parsed.expiresAtEpochSeconds)) return null;

  const continuity = await loadContinuity();
  const certificate = continuity?.certificates.get(parsed.issuerNodeId);
  if (!continuity || !certificate) return null;

  try {
    const signature = Buffer.from(parsed.signature, "base64url");
    if (signature.length !== 64) return null;
    const valid = verify(
      null,
      Buffer.from(parsed.payload, "utf8"),
      new X509Certificate(certificate).publicKey,
      signature,
    );
    if (!valid) return null;
  } catch {
    return null;
  }

  return {
    sessionId: parsed.sessionId,
    expiresAtEpochSeconds: parsed.expiresAtEpochSeconds,
    issuerNodeId: parsed.issuerNodeId,
  };
}
