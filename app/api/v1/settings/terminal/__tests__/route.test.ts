import { beforeEach, describe, expect, it, vi } from "vitest";

const setTerminalAccount = vi.fn();
const isRootAccount = vi.fn();
const verifyUnlockPassword = vi.fn();
const confirmTotpCode = vi.fn();
const recordLoginFailure = vi.fn();

vi.mock("@/lib/server/modules/auth/api", () => ({
  requireApiSession: async () => ({ session: { userId: "u1", username: "ahmed" }, response: null }),
  getSessionTokenFromRequest: () => "token",
}));
vi.mock("@/lib/server/modules/auth/rate-limit", () => ({
  getLoginRateLimitKey: () => "key",
  isLoginRateLimited: () => false,
  recordLoginFailure: (...args: unknown[]) => recordLoginFailure(...args),
  clearLoginFailures: () => undefined,
}));
vi.mock("@/lib/server/modules/auth/service", () => {
  class AuthError extends Error {
    constructor(message: string, public statusCode: number) {
      super(message);
    }
  }
  return { AuthError, verifyUnlockPassword: (...args: unknown[]) => verifyUnlockPassword(...args) };
});
vi.mock("@/lib/server/modules/auth/totp-service", () => ({
  confirmTotpCode: (...args: unknown[]) => confirmTotpCode(...args),
  hasTotpEnabled: async () => true,
}));
vi.mock("@/lib/server/modules/terminal/account", () => ({
  TerminalAccountError: class extends Error {},
  isRootAccount: (...args: unknown[]) => isRootAccount(...args),
  setTerminalAccount: (...args: unknown[]) => setTerminalAccount(...args),
  readTerminalAccount: async () => ({ available: true, reason: null, account: "root", accounts: [], needsCode: true }),
}));

import { AuthError } from "@/lib/server/modules/auth/service";
import { PUT } from "@/app/api/v1/settings/terminal/route";

const put = (body: unknown) =>
  PUT(new Request("http://localhost/api/v1/settings/terminal", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));

describe("PUT /api/v1/settings/terminal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    verifyUnlockPassword.mockResolvedValue({});
    confirmTotpCode.mockResolvedValue(true);
  });

  it("moves to a normal account without asking anything", async () => {
    isRootAccount.mockResolvedValue(false);
    const response = await put({ account: "ahmed" });
    expect(response.status).toBe(200);
    expect(verifyUnlockPassword).not.toHaveBeenCalled();
    expect(setTerminalAccount).toHaveBeenCalledWith("ahmed");
  });

  it("refuses root without the right password", async () => {
    isRootAccount.mockResolvedValue(true);
    verifyUnlockPassword.mockRejectedValue(new AuthError("Invalid password", 401));
    const response = await put({ account: "root", password: "nope", code: "123456" });
    expect(response.status).toBe(401);
    expect(recordLoginFailure).toHaveBeenCalled();
    expect(setTerminalAccount).not.toHaveBeenCalled();
  });

  it("refuses root without the right 2FA code", async () => {
    isRootAccount.mockResolvedValue(true);
    confirmTotpCode.mockResolvedValue(false);
    const response = await put({ account: "root", password: "right", code: "000000" });
    expect(response.status).toBe(401);
    expect(setTerminalAccount).not.toHaveBeenCalled();
  });

  it("moves to root with the password and the code", async () => {
    isRootAccount.mockResolvedValue(true);
    const response = await put({ account: "root", password: "right", code: "123456" });
    expect(response.status).toBe(200);
    expect(confirmTotpCode).toHaveBeenCalledWith("u1", "123456");
    expect(setTerminalAccount).toHaveBeenCalledWith("root");
  });
});
