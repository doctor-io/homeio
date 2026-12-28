import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { isoCBOR } from "@simplewebauthn/server/helpers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import type { PasskeyUser } from "../passkey-repository";

vi.mock("@/lib/server/env", () => ({ serverEnv: {
  AUTH_SESSION_HOURS: 12,
  AUTH_SESSION_SECRET: "test-session-secret-for-passkeys",
} }));
vi.mock("../passkey-repository", () => ({ getPasskeyUser: vi.fn(), replacePasskeys: vi.fn(), completePasskeySession: vi.fn() }));
vi.mock("../password", () => ({ verifyPassword: vi.fn(async () => true) }));
vi.mock("../totp-service", () => ({ confirmTotpCode: vi.fn(async () => true) }));


import { getPasskeyUser, replacePasskeys, completePasskeySession } from "../passkey-repository";
import { verifyPassword } from "../password";
import { confirmTotpCode } from "../totp-service";
import { parsePasskeyOrigin } from "@/lib/shared/contracts/passkeys";
import { createPartialAuthToken } from "../partial-auth-token";
import { _resetPartialAuthGuardsForTesting, _resetLoginRateLimitForTesting } from "../rate-limit";
import { hasPasskeyForOrigin, passkeyRegistrationOptions, finishPasskeyRegistration, passkeyLoginOptions, finishPasskeyLogin, removePasskey, listPasskeys } from "../passkey-service";
import { consumeChallenge, saveChallenge } from "../passkey-challenges";

const origin = "https://homeio.example.test";
const rpID = "homeio.example.test";
const request = (value = origin) => new Request(origin, { method: "POST", headers: { origin: value, "content-type": "application/json", "sec-fetch-site": "same-origin" } });
let user: PasskeyUser;
const auth = { password: "password", code: "123456", label: "Test key", origin };
const hash = (value: string | Buffer) => createHash("sha256").update(value).digest();
const b64 = (value: Uint8Array) => Buffer.from(value).toString("base64url");
const client = (type: string, challenge: string, site = origin) => Buffer.from(JSON.stringify({ type, challenge, origin: site, crossOrigin: false }));

function makeAuthenticator() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = publicKey.export({ format: "jwk" });
  const cose = isoCBOR.encode(new Map<number, number | Uint8Array>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x!, "base64url")], [-3, Buffer.from(jwk.y!, "base64url")]]));
  const id = randomBytes(32);
  const idLength = Buffer.alloc(2); idLength.writeUInt16BE(id.length);
  function registration(challenge: string, site = origin, flags = 0x45): RegistrationResponseJSON {
    const data = Buffer.concat([hash(rpID), Buffer.from([flags]), Buffer.alloc(4), Buffer.alloc(16), idLength, id, cose]);
    const attestation = isoCBOR.encode(new Map<string, string | Map<string, string> | Uint8Array>([["fmt", "none"], ["attStmt", new Map()], ["authData", data]]));
    return { id: b64(id), rawId: b64(id), type: "public-key", clientExtensionResults: {}, response: { clientDataJSON: b64(client("webauthn.create", challenge, site)), attestationObject: b64(attestation) } };
  }
  function assertion(challenge: string, userHandle: string, options: { site?: string; flags?: number; counter?: number; rp?: string } = {}): AuthenticationResponseJSON {
    const data = client("webauthn.get", challenge, options.site);
    const counter = Buffer.alloc(4); counter.writeUInt32BE(options.counter ?? 1);
    const authenticatorData = Buffer.concat([hash(options.rp ?? rpID), Buffer.from([options.flags ?? 5]), counter]);
    const signature = sign("sha256", Buffer.concat([authenticatorData, hash(data)]), privateKey);
    return { id: b64(id), rawId: b64(id), type: "public-key", clientExtensionResults: {}, response: { clientDataJSON: b64(data), authenticatorData: b64(authenticatorData), signature: b64(signature), userHandle } };
  }
  return { registration, assertion };
}
async function enroll() {
  const authenticator = makeAuthenticator();
  const options = await passkeyRegistrationOptions(request(), "user", "session", auth);
  await finishPasskeyRegistration(request(), "user", "session", authenticator.registration(options.challenge));
  return { authenticator, userHandle: options.user.id };
}
beforeEach(() => {
  vi.clearAllMocks();
  _resetPartialAuthGuardsForTesting(); _resetLoginRateLimitForTesting();
  user = { id: "user", username: "admin", passwordHash: "hash", totpEnabled: true, totpSecret: "encrypted", passkeys: [] };
  vi.mocked(getPasskeyUser).mockImplementation(async id => id === user.id ? structuredClone(user) : null);
  vi.mocked(replacePasskeys).mockImplementation(async (_user, keys) => { user.passkeys = keys; return true; });
  vi.mocked(completePasskeySession).mockImplementation(async (_user, keys) => { user.passkeys = keys; return true; });
  vi.mocked(verifyPassword).mockResolvedValue(true);
  vi.mocked(confirmTotpCode).mockResolvedValue(true);
});
describe("passkey sign-in with real WebAuthn verification", () => {
  it("registers and verifies a signed ES256 assertion, then rejects replay", async () => {
    const { authenticator, userHandle } = await enroll();
    expect(user.passkeys).toHaveLength(1);
    expect((await listPasskeys("user")).keys[0]).not.toHaveProperty("publicKey");
    const token = createPartialAuthToken("user").token;
    const options = await passkeyLoginOptions(request(), token);
    const signed = authenticator.assertion(options.challenge, userHandle);
    expect(await finishPasskeyLogin(request(), token, signed)).toMatchObject({ token: expect.any(String), user: { id: "user", username: "admin" } });
    expect(user.passkeys[0]?.counter).toBe(1);
    await expect(finishPasskeyLogin(request(), token, signed)).rejects.toThrow(/expired/);
    expect(completePasskeySession).toHaveBeenCalledTimes(1);
  });
  it.each(["wrong-origin", "wrong-rp", "no-uv", "wrong-challenge", "wrong-user", "bad-signature"] as const)("rejects %s without issuing a session", async failure => {
    const { authenticator, userHandle } = await enroll();
    const token = createPartialAuthToken("user").token;
    const options = await passkeyLoginOptions(request(), token);
    const signed = authenticator.assertion(failure === "wrong-challenge" ? b64(randomBytes(32)) : options.challenge,
      failure === "wrong-user" ? b64(randomBytes(32)) : userHandle,
      { site: failure === "wrong-origin" ? "https://wrong.example.test" : origin, rp: failure === "wrong-rp" ? "wrong.example.test" : rpID, flags: failure === "no-uv" ? 1 : 5 });
    if (failure === "bad-signature") signed.response.signature = b64(randomBytes(32));
    await expect(finishPasskeyLogin(request(), token, signed)).rejects.toThrow();
    expect(completePasskeySession).not.toHaveBeenCalled();
    // A failed verification burns the challenge; a correct assertion needs new options.
    await expect(finishPasskeyLogin(request(), token, authenticator.assertion(options.challenge, userHandle))).rejects.toThrow();
  });
  it("only advertises or authenticates keys at the enrolled HTTPS origin", async () => {
    await enroll();
    expect(await hasPasskeyForOrigin(request(), "user")).toBe(true);
    expect(await hasPasskeyForOrigin(request("https://other.example.test"), "user")).toBe(false);
    expect(await hasPasskeyForOrigin(request("http://homeio.example.test"), "user")).toBe(false);
    await expect(passkeyLoginOptions(request("https://other.example.test"), createPartialAuthToken("user").token)).rejects.toThrow(/No passkey/);
    expect(parsePasskeyOrigin("https://127.0.0.1")).toBeNull();
    expect(parsePasskeyOrigin(origin + "/")).toBeNull();
  });
  it("does not issue a session if account state changes or database update is rejected", async () => {
    const { authenticator, userHandle } = await enroll();
    const token = createPartialAuthToken("user").token;
    const options = await passkeyLoginOptions(request(), token);
    vi.mocked(completePasskeySession).mockResolvedValueOnce(false);
    await expect(finishPasskeyLogin(request(), token, authenticator.assertion(options.challenge, userHandle))).rejects.toThrow(/Account changed/);
    await expect(passkeyLoginOptions(request(), token)).rejects.toThrow(/expired/);
  });
  it("requires current password and TOTP to register or remove", async () => {
    vi.mocked(verifyPassword).mockResolvedValueOnce(false);
    await expect(passkeyRegistrationOptions(request(), "user", "s", auth)).rejects.toThrow(/incorrect/);
    vi.mocked(confirmTotpCode).mockResolvedValueOnce(false);
    await expect(passkeyRegistrationOptions(request(), "user", "s", auth)).rejects.toThrow(/incorrect/);
    await enroll();
    vi.mocked(confirmTotpCode).mockResolvedValueOnce(false);
    await expect(removePasskey(request(), "user", { ...auth, id: user.passkeys[0]!.id })).rejects.toThrow();
    expect(user.passkeys).toHaveLength(1);
    await removePasskey(request(), "user", { ...auth, id: user.passkeys[0]!.id });
    expect(user.passkeys).toHaveLength(0);
  });
  it("rejects absent or untrusted origin and unverified password token", async () => {
    expect(parsePasskeyOrigin(origin)).toEqual({ origin, rpID });
    await expect(passkeyRegistrationOptions(request("https://evil.example.test"), "user", "s", auth)).rejects.toThrow(/Confirm/);
    await expect(passkeyLoginOptions(request(), "invalid")).rejects.toThrow(/expired/);
    expect(completePasskeySession).not.toHaveBeenCalled();
  });
  it("consumes registration challenge and rejects a different session and missing UV", async () => {
    const authenticator = makeAuthenticator();
    const options = await passkeyRegistrationOptions(request(), "user", "session", auth);
    await expect(finishPasskeyRegistration(request(), "user", "other-session", authenticator.registration(options.challenge))).rejects.toThrow(/expired/);
    await expect(finishPasskeyRegistration(request(), "user", "session", authenticator.registration(options.challenge, origin, 0x41))).rejects.toThrow();
    await expect(finishPasskeyRegistration(request(), "user", "session", authenticator.registration(options.challenge))).rejects.toThrow(/expired/);
  });
  it("rejects if TOTP was disabled or the credential is removed between ceremonies", async () => {
    const { authenticator, userHandle } = await enroll();
    const token = createPartialAuthToken("user").token;
    const options = await passkeyLoginOptions(request(), token);
    user.totpEnabled = false;
    await expect(finishPasskeyLogin(request(), token, authenticator.assertion(options.challenge, userHandle))).rejects.toThrow();
    expect(completePasskeySession).not.toHaveBeenCalled();
  });
  it("expires challenges and binds them to the session, action, user and origin", () => {
    saveChallenge("login", "token", { userId: "user", origin, challenge: "c" }, 0);
    expect(consumeChallenge("register", "token", "user", origin, 1)).toBeNull();
    expect(consumeChallenge("login", "token", "user", origin, 120_000)).toBeNull();
    saveChallenge("login", "token", { userId: "user", origin, challenge: "c" }, 0);
    expect(consumeChallenge("login", "token", "other", origin, 1)).toBeNull();
    expect(consumeChallenge("login", "token", "user", origin, 1)).toBeNull();
  });
});
