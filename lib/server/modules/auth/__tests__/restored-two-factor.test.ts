import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { serverEnv, listUsersWithTwoFactor, clearTotpEnrollment, createNotification } = vi.hoisted(() => ({
  serverEnv: { AUTH_SESSION_SECRET: "" },
  listUsersWithTwoFactor: vi.fn(),
  clearTotpEnrollment: vi.fn(),
  createNotification: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/env", () => ({ serverEnv }));
vi.mock("@/lib/server/logging/logger", () => ({ logServerAction: vi.fn() }));
vi.mock("@/lib/server/modules/auth/repository", () => ({ listUsersWithTwoFactor, clearTotpEnrollment }));
vi.mock("@/lib/server/modules/notifications/service", () => ({ createNotification }));

import { turnOffUnreadableTwoFactor } from "@/lib/server/modules/auth/restored-two-factor";
import { encryptSecret } from "@/lib/server/modules/auth/totp-crypto";

const THIS_SERVER = "this-server-".repeat(4);
const OTHER_SERVER = "other-server-".repeat(4);
let folder: string;
let marker: string;

function sealedOn(secret: string) {
  serverEnv.AUTH_SESSION_SECRET = secret;
  const sealed = encryptSecret("JBSWY3DPEHPK3PXP");
  serverEnv.AUTH_SESSION_SECRET = THIS_SERVER;
  return sealed;
}
const markerExists = () => stat(marker).then(() => true, () => false);

beforeEach(async () => {
  vi.resetAllMocks();
  folder = await mkdtemp(path.join(os.tmpdir(), "homeio-restored-"));
  marker = path.join(folder, "accounts-restored");
  await writeFile(marker, "");
});
afterEach(() => rm(folder, { recursive: true, force: true }));

describe("turnOffUnreadableTwoFactor", () => {
  it("lets in an account whose codes were sealed on another server, and says so", async () => {
    listUsersWithTwoFactor.mockResolvedValue([
      { id: "moved", totpSecret: sealedOn(OTHER_SERVER) },
      { id: "kept", totpSecret: sealedOn(THIS_SERVER) },
    ]);

    await turnOffUnreadableTwoFactor(marker);

    expect(clearTotpEnrollment.mock.calls).toEqual([["moved"]]);
    expect(createNotification).toHaveBeenCalledOnce();
    expect(createNotification.mock.calls[0][0]).toMatchObject({ category: "security" });
    expect(await markerExists()).toBe(false);
  });

  it("changes nothing when the backup is from this server", async () => {
    listUsersWithTwoFactor.mockResolvedValue([{ id: "kept", totpSecret: sealedOn(THIS_SERVER) }]);

    await turnOffUnreadableTwoFactor(marker);

    expect(clearTotpEnrollment).not.toHaveBeenCalled();
    expect(createNotification).not.toHaveBeenCalled();
    expect(await markerExists()).toBe(false);
  });

  it("never touches two-factor outside a restore, even with codes it cannot read", async () => {
    await rm(marker);
    listUsersWithTwoFactor.mockResolvedValue([{ id: "moved", totpSecret: sealedOn(OTHER_SERVER) }]);

    await turnOffUnreadableTwoFactor(marker);

    expect(clearTotpEnrollment).not.toHaveBeenCalled();
  });

  it("tries again at the next start when the database does not answer", async () => {
    listUsersWithTwoFactor.mockRejectedValue(new Error("connection refused"));

    await turnOffUnreadableTwoFactor(marker);

    expect(await markerExists()).toBe(true);
  });
});
