export const AUTH_SESSION_COOKIE_NAME = "homeio_session";

/**
 * Portable backup-computer session cookie. The ordinary session cookie is
 * signed with this computer's own secret and never leaves it; this second
 * cookie carries the same session id signed by the issuing computer's
 * Ed25519 node identity, so the paired computer can verify it against the
 * pinned peer certificate after a switch — no node secret is ever copied.
 * Format: ha1.<sessionId>.<expiresAtEpochSeconds>.<issuerNodeId>.<signature>
 */
export const HA_SESSION_COOKIE_NAME = "homeio_session_ha";

export type HaSessionTokenParts = {
  payload: string;
  sessionId: string;
  expiresAtEpochSeconds: number;
  issuerNodeId: string;
  signature: string;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function buildHaSessionPayload(
  sessionId: string,
  expiresAtEpochSeconds: number,
  issuerNodeId: string,
) {
  return `ha1.${sessionId}.${expiresAtEpochSeconds}.${issuerNodeId}`;
}

export function parseHaSessionToken(token: string): HaSessionTokenParts | null {
  const parts = token.split(".");
  if (parts.length !== 5 || parts[0] !== "ha1") return null;

  const [, sessionId, expiresAtRaw, issuerNodeId, signature] = parts;
  const expiresAtEpochSeconds = Number(expiresAtRaw);

  if (
    !UUID.test(sessionId) ||
    !UUID.test(issuerNodeId) ||
    !Number.isSafeInteger(expiresAtEpochSeconds) ||
    expiresAtEpochSeconds <= 0 ||
    !/^[A-Za-z0-9_-]{86}$/.test(signature)
  ) {
    return null;
  }

  return {
    payload: buildHaSessionPayload(sessionId, expiresAtEpochSeconds, issuerNodeId),
    sessionId,
    expiresAtEpochSeconds,
    issuerNodeId,
    signature,
  };
}

export type SessionTokenParts = {
  payload: string;
  sessionId: string;
  expiresAtEpochSeconds: number;
  signature: string;
};

export function buildSessionPayload(
  sessionId: string,
  expiresAtEpochSeconds: number,
) {
  return `${sessionId}.${expiresAtEpochSeconds}`;
}

export function parseSessionToken(token: string): SessionTokenParts | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;

  const [sessionId, expiresAtRaw, signature] = parts;
  const expiresAtEpochSeconds = Number(expiresAtRaw);

  if (!sessionId || !Number.isFinite(expiresAtEpochSeconds) || !signature) {
    return null;
  }

  return {
    payload: buildSessionPayload(sessionId, expiresAtEpochSeconds),
    sessionId,
    expiresAtEpochSeconds,
    signature,
  };
}

export function isSessionExpired(expiresAtEpochSeconds: number) {
  return Date.now() >= expiresAtEpochSeconds * 1000;
}
