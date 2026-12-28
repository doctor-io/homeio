import "server-only";

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse, type AuthenticationResponseJSON, type RegistrationResponseJSON } from "@simplewebauthn/server";
import { serverEnv } from "@/lib/server/env";
import { parsePasskeyOrigin, type PasskeyList } from "@/lib/shared/contracts/passkeys";
import { getPasskeyUser, replacePasskeys, completePasskeySession, type PasskeyUser } from "./passkey-repository";
import { consumeChallenge, saveChallenge } from "./passkey-challenges";
import { verifyPassword } from "./password";
import { confirmTotpCode } from "./totp-service";
import { getLoginRateLimitKey, isLoginRateLimited, recordLoginFailure, clearLoginFailures, isPartialAuthTokenBlocked, isPartialAuthTokenConsumed, recordPartialAuthFailure, markPartialAuthTokenConsumed, takeTotpLoginAttempt, clearTotpLoginAttempts } from "./rate-limit";
import { verifyPartialAuthToken } from "./partial-auth-token";
import { createSessionToken } from "./session-token";
import { sanitizePasskeys, isPasskeyJsonRequest } from "./passkey-input";

const MAX_KEYS = 10;
export class PasskeyError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

function requireOrigin(request: Request) {
  const config = parsePasskeyOrigin(request.headers.get("origin"));
  if (!config || !isPasskeyJsonRequest(request)) throw new PasskeyError("Passkeys require Homeio to be open at a trusted HTTPS address.", 403);
  return config;
}

// Bind an unfinished ceremony to the security state without retaining the
// password hash or encrypted authenticator secret in the challenge store.
function securityStamp(user: PasskeyUser) {
  return createHash("sha256").update(JSON.stringify([user.passwordHash, user.totpSecret, user.totpEnabled])).digest("hex");
}

async function enrolledUser(userId: string) {
  const user = await getPasskeyUser(userId);
  if (!user?.totpEnabled || !user.totpSecret) throw new PasskeyError("Set up authenticator two-factor first.", 403);
  if (!Array.isArray(user.passkeys) || sanitizePasskeys(user.passkeys).length !== user.passkeys.length) {
    throw new PasskeyError("Passkey data is unavailable. Use your authenticator or backup code.", 409);
  }
  return user;
}

export async function listPasskeys(userId: string): Promise<PasskeyList> {
  const user = await getPasskeyUser(userId);
  return { keys: sanitizePasskeys(user?.passkeys).map(({ id, label, origin, createdAt }) => ({ id, label, origin, createdAt })) };
}

/** Called only after password authentication. Never block the TOTP fallback. */
export async function hasPasskeyForOrigin(request: Request, userId: string) {
  const config = parsePasskeyOrigin(request.headers.get("origin"));
  if (!config) return false;
  const user = await getPasskeyUser(userId).catch(() => null);
  return Boolean(user?.totpEnabled && user.totpSecret &&
    sanitizePasskeys(user.passkeys).some(key => key.origin === config.origin));
}

async function proveEnrollment(request: Request, userId: string, password: string, code: string) {
  const user = await enrolledUser(userId);
  const key = getLoginRateLimitKey(request, "passkey-management:" + userId);
  if (isLoginRateLimited(key)) throw new PasskeyError("Too many attempts. Try again later.", 429);
  if (!await verifyPassword(password, user.passwordHash) || !await confirmTotpCode(userId, code)) {
    recordLoginFailure(key);
    throw new PasskeyError("Password or authenticator code is incorrect.", 401);
  }
  const current = await enrolledUser(userId);
  if (securityStamp(current) !== securityStamp(user)) throw new PasskeyError("Account changed. Start again.", 409);
  clearLoginFailures(key);
  return current;
}

export async function passkeyRegistrationOptions(request: Request, userId: string, token: string, input: { password: string; code: string; label: string; origin: string }) {
  const { origin, rpID } = requireOrigin(request);
  // The settings form visibly confirms the exact current address; this is the
  // only way a new origin becomes trusted. Login trusts stored credentials only.
  if (input.origin !== origin) throw new PasskeyError("Confirm the HTTPS address shown in Settings.", 403);
  const user = await proveEnrollment(request, userId, input.password, input.code);
  if (user.passkeys.length >= MAX_KEYS) throw new PasskeyError("Remove a passkey before adding another.");
  const existingHandle = user.passkeys.find(key => key.origin === origin)?.userHandle;
  const handle = existingHandle ? Buffer.from(existingHandle, "base64url") : randomBytes(32);
  const options = await generateRegistrationOptions({
    rpName: "Homeio", rpID, userName: user.username, userID: handle,
    attestationType: "none", authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
    excludeCredentials: user.passkeys.filter(k => k.origin === origin).map(k => ({ id: k.id })),
    supportedAlgorithmIDs: [-7, -257], timeout: 120_000,
  });
  if (!saveChallenge("register", token, { challenge: options.challenge, userId, origin,
    securityStamp: securityStamp(user), enrollment: { userHandle: handle.toString("base64url"), label: input.label } })) {
    throw new PasskeyError("Too many pending requests. Try again shortly.", 429);
  }
  return options;
}

export async function finishPasskeyRegistration(request: Request, userId: string, token: string, response: RegistrationResponseJSON) {
  const { origin, rpID } = requireOrigin(request);
  const saved = consumeChallenge("register", token, userId, origin);
  const user = await enrolledUser(userId);
  if (!saved?.enrollment || saved.securityStamp !== securityStamp(user)) throw new PasskeyError("Registration expired. Start again.");
  const result = await verifyRegistrationResponse({ response, expectedChallenge: saved.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true, supportedAlgorithmIDs: [-7, -257] }).catch(() => null);
  if (!result?.verified || !result.registrationInfo.userVerified) throw new PasskeyError("Could not verify the passkey.", 401);
  const { credential, credentialDeviceType, credentialBackedUp } = result.registrationInfo;
  if (user.passkeys.length >= MAX_KEYS || user.passkeys.some(k => k.id === credential.id)) throw new PasskeyError("Passkey already registered or limit reached.");
  // Parallel registrations at one origin must not introduce different handles.
  if (user.passkeys.some(k => k.origin === origin && k.userHandle !== saved.enrollment!.userHandle)) throw new PasskeyError("Account changed. Start again.", 409);
  if (!await replacePasskeys(user, [...user.passkeys, {
    id: credential.id, publicKey: Buffer.from(credential.publicKey).toString("base64url"), counter: credential.counter,
    origin, label: saved.enrollment.label, userHandle: saved.enrollment.userHandle, createdAt: new Date().toISOString(),
    deviceType: credentialDeviceType, backedUp: credentialBackedUp,
  }])) throw new PasskeyError("Account changed. Start again.", 409);
}

export async function removePasskey(request: Request, userId: string, input: { id: string; password: string; code: string }) {
  requireOrigin(request);
  const user = await proveEnrollment(request, userId, input.password, input.code);
  if (!user.passkeys.some(k => k.id === input.id)) throw new PasskeyError("Passkey not found.", 404);
  if (!await replacePasskeys(user, user.passkeys.filter(k => k.id !== input.id))) throw new PasskeyError("Account changed. Try again.", 409);
}

function validPartial(token: string) {
  const verified = verifyPartialAuthToken(token);
  if (!verified || isPartialAuthTokenConsumed(token)) throw new PasskeyError("Sign-in expired. Enter your password again.", 401);
  if (isPartialAuthTokenBlocked(token)) throw new PasskeyError("Too many attempts. Enter your password again.", 429);
  return verified;
}

export async function passkeyLoginOptions(request: Request, token: string) {
  const { origin, rpID } = requireOrigin(request);
  const verified = validPartial(token);
  const user = await enrolledUser(verified.userId);
  const keys = user.passkeys.filter(k => k.origin === origin);
  if (!keys.length) throw new PasskeyError("No passkey is registered for this address. Use your authenticator or backup code.", 404);
  const options = await generateAuthenticationOptions({ rpID, userVerification: "required", allowCredentials: keys.map(k => ({ id: k.id })), timeout: 120_000 });
  if (!saveChallenge("login", token, { challenge: options.challenge, userId: user.id, origin, securityStamp: securityStamp(user) })) {
    throw new PasskeyError("Too many pending requests. Try again shortly.", 429);
  }
  return options;
}

export async function finishPasskeyLogin(request: Request, token: string, response: AuthenticationResponseJSON) {
  const { origin, rpID } = requireOrigin(request);
  const partial = validPartial(token);
  if (!takeTotpLoginAttempt(partial.userId)) throw new PasskeyError("Too many two-factor attempts. Try again later.", 429);
  const saved = consumeChallenge("login", token, partial.userId, origin);
  try {
    const user = await enrolledUser(partial.userId);
    const key = user.passkeys.find(k => k.origin === origin && k.id === response.id);
    if (!saved || saved.securityStamp !== securityStamp(user) || !key ||
        (response.response?.userHandle && response.response.userHandle !== key.userHandle)) throw new PasskeyError("Could not verify the passkey.", 401);
    const result = await verifyAuthenticationResponse({ response, expectedChallenge: saved.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
      credential: { id: key.id, publicKey: new Uint8Array(Buffer.from(key.publicKey, "base64url")), counter: key.counter } }).catch(() => null);
    if (!result?.verified || !result.authenticationInfo.userVerified || result.authenticationInfo.credentialDeviceType !== key.deviceType) throw new PasskeyError("Could not verify the passkey.", 401);
    validPartial(token);
    // Fail closed if the transaction fails; re-entering the password gets a new token.
    markPartialAuthTokenConsumed(token, partial.expiresAtEpochSeconds);
    const sessionId = randomUUID();
    const expiresAt = new Date(Date.now() + serverEnv.AUTH_SESSION_HOURS * 60 * 60 * 1000);
    if (!await completePasskeySession(user, user.passkeys.map(k => k.id === key.id ? { ...k, counter: result.authenticationInfo.newCounter, backedUp: result.authenticationInfo.credentialBackedUp } : k), { id: sessionId, expiresAt })) {
      throw new PasskeyError("Account changed. Sign in again.", 409);
    }
    clearTotpLoginAttempts(partial.userId);
    return { token: createSessionToken(sessionId, Math.floor(expiresAt.getTime() / 1000)), expiresAt, user: { id: user.id, username: user.username } };
  } catch (error) {
    recordPartialAuthFailure(token, partial.expiresAtEpochSeconds);
    throw error;
  }
}
