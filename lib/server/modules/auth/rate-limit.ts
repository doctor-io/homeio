import "server-only";

import { createHash } from "node:crypto";

import { CLIENT_IP_HEADER } from "@/lib/server/modules/auth/client-ip";

const LOGIN_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_RATE_LIMIT_MAX_FAILURES = 5;
const USER_RATE_LIMIT_MAX_FAILURES = 10;

type LoginAttemptRecord = {
  failures: number;
  resetAt: number;
};

const loginAttempts = new Map<string, LoginAttemptRecord>();
const userAttempts = new Map<string, LoginAttemptRecord>();

function normalizeUsername(username: string) {
  return username.trim().toLowerCase();
}

/** The address server.ts resolved for this request; see client-ip.ts. */
export function getClientIp(request: Request) {
  return request.headers.get(CLIENT_IP_HEADER) || "unknown";
}

/**
 * Who an attempt is aimed at, and where it came from.
 *
 * Kept as two fields rather than one `identity:ip` string because the string
 * used to be split back apart to recover the identity — and `split(":")[0]` is
 * only the identity when the identity itself contains no colon. It does for an
 * API token, whose key reads `token:<prefix>:<ip>`, so every token in the
 * install shared the single bucket named "token": ten wrong guesses spread
 * across two tokens locked out a third that had never been touched, and the
 * account-level protection was decorative for tokens, since any one token
 * succeeding emptied the bucket for all of them. Nothing is parsed out of a
 * concatenation now; the identity arrives whole and stays whole.
 */
export type LoginRateLimitKey = {
  identity: string;
  ip: string;
};

/**
 * A separator that cannot occur in an identity or an address, so no two
 * different pairs can name the same bucket. Joined, never split apart again —
 * this is a map key, not a record to be read back.
 */
const BUCKET_SEPARATOR = "\u0000";

function sourceBucketOf(key: LoginRateLimitKey) {
  return `${key.identity}${BUCKET_SEPARATOR}${key.ip}`;
}

export function getLoginRateLimitKey(
  request: Request,
  username: string,
): LoginRateLimitKey {
  return { identity: normalizeUsername(username), ip: getClientIp(request) };
}

export function isLoginRateLimited(key: LoginRateLimitKey, now = Date.now()) {
  const bucket = sourceBucketOf(key);
  const record = loginAttempts.get(bucket);
  if (record) {
    if (record.resetAt <= now) {
      loginAttempts.delete(bucket);
    } else if (record.failures >= LOGIN_RATE_LIMIT_MAX_FAILURES) {
      return true;
    }
  }

  // Identity-level lockout: guard against distributed/spoofed attacks on one
  // account or one token, where each source stays under the per-source limit.
  const userRecord = userAttempts.get(key.identity);
  if (userRecord) {
    if (userRecord.resetAt <= now) {
      userAttempts.delete(key.identity);
    } else if (userRecord.failures >= USER_RATE_LIMIT_MAX_FAILURES) {
      return true;
    }
  }

  return false;
}

/**
 * Records a failed sign-in and returns how many have accumulated in the current
 * window. Callers that only throttle can ignore the value; the count is what
 * lets a security notification fire once, when the lockout threshold is
 * reached, instead of once per attempt.
 */
export function recordLoginFailure(key: LoginRateLimitKey, now = Date.now()) {
  const bucket = sourceBucketOf(key);
  const existing = loginAttempts.get(bucket);
  if (!existing || existing.resetAt <= now) {
    loginAttempts.set(bucket, {
      failures: 1,
      resetAt: now + LOGIN_RATE_LIMIT_WINDOW_MS,
    });
  } else {
    existing.failures += 1;
  }

  // Identity-level counter, so a spread of source addresses still trips a lockout.
  const existingUser = userAttempts.get(key.identity);
  if (!existingUser || existingUser.resetAt <= now) {
    userAttempts.set(key.identity, {
      failures: 1,
      resetAt: now + LOGIN_RATE_LIMIT_WINDOW_MS,
    });
  } else {
    existingUser.failures += 1;
  }

  return loginAttempts.get(bucket)?.failures ?? 1;
}

/** The failure count at which sign-in is refused, and worth telling someone about. */
export const LOGIN_FAILURE_ALERT_THRESHOLD = LOGIN_RATE_LIMIT_MAX_FAILURES;

export function clearLoginFailures(key: LoginRateLimitKey) {
  loginAttempts.delete(sourceBucketOf(key));
  userAttempts.delete(key.identity);
}

export function _resetLoginRateLimitForTesting() {
  loginAttempts.clear();
  userAttempts.clear();
}

// --- TOTP single-use guard ---------------------------------------------------
//
// RFC 6238 verification allows a small clock-drift window (±1 step by default),
// which means the same 6-digit code is valid for ~90 seconds. We must not let
// an attacker that observes a code reuse it during that window. We track the
// most recently accepted code per user and reject any retry of the exact same
// code until the acceptance window has elapsed.

const TOTP_REPLAY_RECORD_TTL_MS = 120 * 1000;

type TotpReplayRecord = {
  code: string;
  expiresAt: number;
};

const totpReplayGuard = new Map<string, TotpReplayRecord>();

export function isTotpCodeReplayed(
  userId: string,
  code: string,
  now = Date.now(),
) {
  const record = totpReplayGuard.get(userId);
  if (!record) return false;

  if (record.expiresAt <= now) {
    totpReplayGuard.delete(userId);
    return false;
  }

  return record.code === code;
}

export function markTotpCodeUsed(userId: string, code: string, now = Date.now()) {
  totpReplayGuard.set(userId, {
    code,
    expiresAt: now + TOTP_REPLAY_RECORD_TTL_MS,
  });
}

export function _resetTotpReplayGuardForTesting() {
  totpReplayGuard.clear();
}

// --- Partial-auth token guards ----------------------------------------------
//
// Two independent guards keyed by a sha256 fingerprint of the partial-auth
// token. We never keep the raw token in memory; the hash is enough to spot
// repeat callers.
//
// 1. `partialAuthFailureGuard` rate-limits brute-force grinding against the
//    /api/v1/auth/login/totp endpoint. The token itself is allowed to be
//    re-tried until expiry (per the A8 spec), but five wrong codes against
//    the same token trip a 429 until the token's natural expiry.
// 2. `partialAuthConsumedGuard` enforces single-use: once a token success-
//    fully exchanges for a real session, subsequent presentations of that
//    same token are rejected even if cryptographically valid.

const PARTIAL_AUTH_MAX_FAILURES = 5;
// The per-token limit alone is not enough: the password buys a new token.
const TOTP_LOGIN_MAX_ATTEMPTS = 10;
const PARTIAL_AUTH_GUARD_BUFFER_MS = 30 * 1000;

type PartialAuthFailureRecord = {
  failures: number;
  expiresAt: number;
};

const partialAuthFailureGuard = new Map<string, PartialAuthFailureRecord>();
const partialAuthConsumedGuard = new Map<string, number>();

declare global {
  var __homeioTotpLoginAttempts: Map<string, LoginAttemptRecord> | undefined;
}

// The sign-in route and the app gate (server.ts) each get their own copy of
// this module, so the count for an account lives on globalThis.
const totpLoginAttempts = (globalThis.__homeioTotpLoginAttempts ??= new Map());

/**
 * Counts one two-factor sign-in attempt against the account, whatever partial
 * token it came with. Returns false, without counting, once the window is used
 * up. Call it before checking the code, so attempts sent together all count.
 */
export function takeTotpLoginAttempt(userId: string, now = Date.now()): boolean {
  const record = totpLoginAttempts.get(userId);
  if (!record || record.resetAt <= now) {
    totpLoginAttempts.set(userId, { failures: 1, resetAt: now + LOGIN_RATE_LIMIT_WINDOW_MS });
    return true;
  }
  if (record.failures >= TOTP_LOGIN_MAX_ATTEMPTS) return false;
  record.failures += 1;
  return true;
}

export function clearTotpLoginAttempts(userId: string) {
  totpLoginAttempts.delete(userId);
}

function fingerprintPartialAuthToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function evictExpiredPartialAuthRecords(now: number) {
  // Cheap O(n) sweep — these maps stay small (one entry per active partial
  // token, capped by the 5-minute TTL). Run it from the read paths so we
  // don't need a separate timer.
  for (const [key, record] of partialAuthFailureGuard) {
    if (record.expiresAt <= now) partialAuthFailureGuard.delete(key);
  }
  for (const [key, expiresAt] of partialAuthConsumedGuard) {
    if (expiresAt <= now) partialAuthConsumedGuard.delete(key);
  }
}

/**
 * Returns true iff the given partial-auth token has accumulated enough
 * failed code attempts that further attempts must be refused with 429.
 * The block lasts until the token's own expiry; the token is not
 * invalidated, only throttled.
 */
export function isPartialAuthTokenBlocked(
  token: string,
  now = Date.now(),
): boolean {
  evictExpiredPartialAuthRecords(now);
  const record = partialAuthFailureGuard.get(fingerprintPartialAuthToken(token));
  if (!record) return false;
  return record.failures >= PARTIAL_AUTH_MAX_FAILURES;
}

/**
 * Records a wrong-code attempt against a partial-auth token. Stored TTL
 * tracks the token's own `expiresAtEpochSeconds` (plus a small buffer) so
 * the record self-evicts when the token would have expired anyway.
 */
export function recordPartialAuthFailure(
  token: string,
  tokenExpiresAtEpochSeconds: number,
  now = Date.now(),
) {
  const key = fingerprintPartialAuthToken(token);
  const expiresAt =
    tokenExpiresAtEpochSeconds * 1000 + PARTIAL_AUTH_GUARD_BUFFER_MS;
  const existing = partialAuthFailureGuard.get(key);
  if (!existing || existing.expiresAt <= now) {
    partialAuthFailureGuard.set(key, { failures: 1, expiresAt });
    return;
  }
  existing.failures += 1;
}

/**
 * Returns true iff this partial-auth token has already been exchanged for a
 * real session. Catches the case where an attacker captures both the partial
 * token and a fresh TOTP code, since the legitimate user's own successful
 * login burned the token.
 */
export function isPartialAuthTokenConsumed(
  token: string,
  now = Date.now(),
): boolean {
  evictExpiredPartialAuthRecords(now);
  const expiresAt = partialAuthConsumedGuard.get(
    fingerprintPartialAuthToken(token),
  );
  if (expiresAt === undefined) return false;
  return expiresAt > now;
}

export function markPartialAuthTokenConsumed(
  token: string,
  tokenExpiresAtEpochSeconds: number,
) {
  partialAuthConsumedGuard.set(
    fingerprintPartialAuthToken(token),
    tokenExpiresAtEpochSeconds * 1000 + PARTIAL_AUTH_GUARD_BUFFER_MS,
  );
}

export function _resetPartialAuthGuardsForTesting() {
  totpLoginAttempts.clear();
  partialAuthFailureGuard.clear();
  partialAuthConsumedGuard.clear();
}
