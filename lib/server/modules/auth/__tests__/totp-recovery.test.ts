import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocked = vi.hoisted(() => ({
  select: vi.fn(), update: vi.fn(), set: vi.fn(), delete: vi.fn(), transaction: vi.fn(),
}));
vi.mock("@/lib/server/env", () => ({ serverEnv: { get AUTH_SESSION_SECRET() { return process.env.AUTH_SESSION_SECRET; } } }));
vi.mock("@/lib/server/db/drizzle", () => ({ db: { select: mocked.select, transaction: mocked.transaction } }));
vi.mock("@/lib/server/db/postgres", () => ({ pgPool: { end: vi.fn() } }));
vi.mock("@/lib/server/storage/data-root", () => ({ resolveStoreStacksRoot: () => "/tmp" }));
import { userForExport, seal } from "@/lib/server/modules/system/settings-export";
import { decryptSecret, encryptSecret } from "../totp-crypto";
import { verifyTotp, verifyBackupCode } from "../totp";
import { recoverAuthenticator } from "../totp-recovery";

const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
function makeFile() {
  vi.stubEnv("AUTH_SESSION_SECRET", "original-server-session-key");
  const row = userForExport({ username: "admin", totpEnabled: true, totpSecret: encryptSecret(secret), totpBackupCodes: encryptSecret('["stale"]') });
  const file = seal(JSON.stringify({ format: "homeio-settings", version: 1, parts: { users: [row] } }), "export-password");
  vi.stubEnv("AUTH_SESSION_SECRET", "destination-server-session-key");
  return file;
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(Date, "now").mockReturnValue(59_000);
  mocked.select.mockReturnValue({ from: () => ({ where: () => ({ limit: async () => [{ id: "target", passwordHash: "target-password-hash" }] }) }) });
  mocked.update.mockReturnValue({ set: mocked.set });
  mocked.set.mockReturnValue({ where: () => ({ returning: async () => [{ id: "target" }] }) });
  mocked.delete.mockReturnValue({ where: async () => undefined });
  mocked.transaction.mockImplementation(async fn => fn({ update: mocked.update, delete: mocked.delete }));
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
describe("local authenticator recovery", () => {
  it("rewraps the original secret, verifies a real code, rotates backup codes and revokes sessions without changing password or account ID", async () => {
    const codes = await recoverAuthenticator({ file: makeFile(), password: "export-password", username: "admin", code: "287082" });
    expect(codes).toHaveLength(10);
    const update = mocked.set.mock.calls[0]![0];
    expect(update.totpEnabled).toBe(true);
    expect(update).not.toHaveProperty("passwordHash");
    expect(update).not.toHaveProperty("id");
    expect(update).not.toHaveProperty("username");
    expect(verifyTotp(decryptSecret(update.totpSecret), "287082")).toBe(true);
    expect((await verifyBackupCode(JSON.parse(decryptSecret(update.totpBackupCodes)), codes[0]!)).matchedHash).not.toBeNull();
    expect(mocked.delete).toHaveBeenCalledOnce();
  });
  it("does not mutate accounts when the file password or current code is wrong", async () => {
    const file = makeFile();
    await expect(recoverAuthenticator({ file, password: "wrong", username: "admin", code: "287082" })).rejects.toThrow();
    await expect(recoverAuthenticator({ file, password: "export-password", username: "admin", code: "000000" })).rejects.toThrow(/did not match/);
    expect(mocked.transaction).not.toHaveBeenCalled();
  });
  it("does not revoke sessions when the account changes during recovery", async () => {
    mocked.set.mockReturnValue({ where: () => ({ returning: async () => [] }) });
    await expect(recoverAuthenticator({ file: makeFile(), password: "export-password", username: "admin", code: "287082" })).rejects.toThrow(/Account changed/);
    expect(mocked.delete).not.toHaveBeenCalled();
  });
  it("refuses when a target account isn't present", async () => {
    const file = makeFile();
    mocked.select.mockReturnValue({ from: () => ({ where: () => ({ limit: async () => [] }) }) });
    await expect(recoverAuthenticator({ file, password: "export-password", username: "admin", code: "287082" })).rejects.toThrow(/does not exist/);
    expect(mocked.transaction).not.toHaveBeenCalled();
  });
});
