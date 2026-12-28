import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/db/drizzle", () => ({ db: {} }));
vi.mock("@/lib/server/storage/data-root", () => ({ resolveStoreStacksRoot: () => "/tmp" }));
vi.mock("@/lib/server/env", () => ({ serverEnv: { get AUTH_SESSION_SECRET() { return process.env.AUTH_SESSION_SECRET; } } }));

import * as totp from "@/lib/server/modules/auth/totp-crypto";
import { verifyTotp } from "@/lib/server/modules/auth/totp";
import { keysInClear, readAuthenticatorRecovery, remoteAccessAfterImport, seal, sealKeysAgain, unseal, userForExport, userFromExport } from "@/lib/server/modules/system/settings-export";
import { openSecret, sealSecret } from "@/lib/server/modules/system/settings-store";

/** Runs as another server would: with its own secret. */
const on = <T,>(secret: string, run: () => T) => {
  vi.stubEnv("AUTH_SESSION_SECRET", secret);
  return run();
};
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });
const travel = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

describe("settings export file", () => {
  it("opens only with its password, and hides what it holds", () => {
    const json = JSON.stringify({ format: "homeio-settings", secret: "cloudflare-token-123" });
    const file = seal(json, "a long password");
    expect(file.includes(Buffer.from("cloudflare-token-123"))).toBe(false);
    expect(unseal(file, "a long password")).toBe(json);
    expect(() => unseal(file, "wrong password")).toThrow("Wrong password");
    expect(() => unseal(Buffer.from("not a homeio file at all, clearly not"), "x")).toThrow("not a Homeio settings file");
  });
});

describe("moving to a server with another secret", () => {
  it("two-factor still works there, and a file from before it did turns it off instead of locking the person out", () => {
    const user = on("old", () => ({ username: "anna", totpEnabled: true, totpSecret: totp.encryptSecret("ABC234"), totpBackupCodes: totp.encryptSecret('["h1"]') }));
    const file = on("old", () => travel(userForExport(user)));
    const there = on("new", () => userFromExport(file));
    expect(there.totpEnabled).toBe(true);
    expect(on("new", () => totp.decryptSecret(String(there.totpSecret)))).toBe("ABC234");
    expect(on("new", () => totp.decryptSecret(String(there.totpBackupCodes)))).toBe('["h1"]');

    expect(on("new", () => userFromExport(travel(user)))).toMatchObject({ username: "anna", totpEnabled: false, totpSecret: null, totpBackupCodes: null });
    // Back on the same server, an older file is still readable.
    expect(on("old", () => userFromExport(travel(user)))).toMatchObject({ totpEnabled: true });
  });

  it("preserves the original authenticator code across encryption keys and time zones", () => {
    // RFC 6238 Appendix B, six-digit variation of the first SHA-1 vector.
    const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
    vi.useFakeTimers();
    vi.setSystemTime(new Date(59_000));
    vi.stubEnv("TZ", "America/Toronto");
    const user = on("old", () => ({ username: "anna", totpEnabled: true, totpSecret: totp.encryptSecret(secret) }));
    const encrypted = on("old", () => seal(JSON.stringify(userForExport(user)), "test-export-password"));
    vi.stubEnv("TZ", "Asia/Kolkata");
    const restored = on("new", () => userFromExport(JSON.parse(unseal(encrypted, "test-export-password"))));
    expect(restored.totpEnabled).toBe(true);
    expect(on("new", () => verifyTotp(totp.decryptSecret(String(restored.totpSecret)), "287082"))).toBe(true);
  });

  it("raw database restoration needs the original TOTP encryption key", () => {
    const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
    const row = on("old", () => ({ totpSecret: totp.encryptSecret(secret), totpEnabled: true }));
    const restored = travel(row);
    expect(restored.totpEnabled).toBe(true);
    expect(() => on("new", () => totp.decryptSecret(restored.totpSecret))).toThrow();
    expect(on("old", () => verifyTotp(totp.decryptSecret(restored.totpSecret), "287082", { now: 59 }))).toBe(true);
  });

  it("uses the encrypted settings file to recover the same authenticator, never raw or other-account material", () => {
    const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
    const user = on("old", () => userForExport({ username: "anna", totpEnabled: true, totpSecret: totp.encryptSecret(secret) }));
    const file = seal(JSON.stringify({ format: "homeio-settings", version: 1, parts: { users: [user] } }), "export-password");
    expect(on("new", () => readAuthenticatorRecovery(file, "export-password", "anna"))).toBe(secret);
    expect(() => readAuthenticatorRecovery(file, "bad-password", "anna")).toThrow();
    expect(() => readAuthenticatorRecovery(file, "export-password", "other")).toThrow();
    const raw = on("old", () => seal(JSON.stringify({ format: "homeio-settings", version: 1, parts: { users: [{ username: "anna", totpEnabled: true, totpSecret: totp.encryptSecret(secret) }] } }), "export-password"));
    expect(() => on("new", () => readAuthenticatorRecovery(raw, "export-password", "anna"))).toThrow(/fresh settings export/);
  });

  it("the VPN keeps its keys, so phones connect without a new file", () => {
    const vpn = on("old", () => ({ enabled: true, serverKeySecret: sealSecret("server"), peers: [{ name: "Phone", presharedKeySecret: sealSecret("psk"), privateKeySecret: null }] }));
    const file = on("old", () => travel(keysInClear(vpn)));
    const there = on("new", () => sealKeysAgain(file)) as typeof vpn;
    expect(JSON.stringify(there)).not.toContain('"server"');
    expect(on("new", () => [openSecret(there.serverKeySecret), openSecret(there.peers[0]!.presharedKeySecret), there.peers[0]!.privateKeySecret])).toEqual(["server", "psk", null]);
    expect(there.peers[0]!.name).toBe("Phone");
  });

  it("remote access stays as it is where it is on; elsewhere only the app list comes, never a name without its token", () => {
    expect(remoteAccessAfterImport({ name: "here", apps: [] }, { name: "anna", apps: ["immich"] })).toBeUndefined();
    expect(remoteAccessAfterImport({}, { name: "anna", apps: ["immich"], notice: "x" })).toEqual({ apps: ["immich"] });
    expect(remoteAccessAfterImport(undefined, {})).toEqual({ apps: [] });
  });
});
