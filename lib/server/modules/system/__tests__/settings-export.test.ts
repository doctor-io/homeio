import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/db/drizzle", () => ({ db: {} }));
vi.mock("@/lib/server/storage/data-root", () => ({ resolveStoreStacksRoot: () => "/tmp" }));
vi.mock("@/lib/server/env", () => ({ serverEnv: { get AUTH_SESSION_SECRET() { return process.env.AUTH_SESSION_SECRET; } } }));

import * as totp from "@/lib/server/modules/auth/totp-crypto";
import { keysInClear, remoteAccessAfterImport, seal, sealKeysAgain, unseal, userForExport, userFromExport } from "@/lib/server/modules/system/settings-export";
import { openSecret, sealSecret } from "@/lib/server/modules/system/settings-store";

/** Runs as another server would: with its own secret. */
const on = <T,>(secret: string, run: () => T) => {
  vi.stubEnv("AUTH_SESSION_SECRET", secret);
  return run();
};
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

  it("retains passkeys only for readable, enabled two-factor accounts", () => {
    const passkeys = [{ id: "credential", publicKey: "public-key", label: "Test key", origin: "https://homeio.example.test", counter: 1, userHandle: "handle", createdAt: "2026-01-01T00:00:00.000Z", deviceType: "singleDevice", backedUp: false }];
    const user = on("old", () => ({ totpEnabled: true, totpSecret: totp.encryptSecret("original"), passkeys }));
    const exported = on("old", () => userForExport(user));
    expect(on("new", () => userFromExport(travel(exported)))).toMatchObject({ totpEnabled: true, passkeys });
    expect(on("new", () => userFromExport(travel(user)))).toMatchObject({ totpEnabled: false, passkeys: [] });
    expect(userFromExport({ totpEnabled: false, passkeys })).toMatchObject({ passkeys: [] });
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
