import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/lib/server/modules/auth/api", () => ({ requireApiSession: vi.fn(), getSessionTokenFromRequest: vi.fn(() => "session-token") }));
vi.mock("@/lib/server/modules/auth/passkey-service", () => ({
  listPasskeys: vi.fn(async () => ({ keys: [] })),
  passkeyRegistrationOptions: vi.fn(async () => ({ challenge: "challenge" })),
  finishPasskeyRegistration: vi.fn(), removePasskey: vi.fn(),
  PasskeyError: class extends Error { status = 403; },
}));
import { GET, POST } from "../route";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { finishPasskeyRegistration, listPasskeys, passkeyRegistrationOptions, removePasskey } from "@/lib/server/modules/auth/passkey-service";
const req = (data?: object) => new Request("https://homeio.example.test/api/v1/auth/passkeys", data ? {
  method: "POST", headers: { origin: "https://homeio.example.test", "content-type": "application/json", "sec-fetch-site": "same-origin" }, body: JSON.stringify(data),
} : {});
const options = { action: "options", password: "password", code: "123456", label: "Laptop", origin: "https://homeio.example.test" };
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireApiSession).mockResolvedValue({ session: { userId: "owner" } as never, response: null });
});
describe("passkey management route", () => {
  it("requires a session for reads and writes", async () => {
    vi.mocked(requireApiSession).mockImplementation(async () => ({ session: null, response: new Response(null, { status: 401 }) as never }));
    expect((await GET(req())).status).toBe(401);
    expect((await POST(req(options))).status).toBe(401);
    expect(listPasskeys).not.toHaveBeenCalled();
    expect(passkeyRegistrationOptions).not.toHaveBeenCalled();
  });
  it("binds enrollment to the authenticated user and session and returns no-store options", async () => {
    const response = await POST(req({ ...options, userId: "attacker-selected-id" }));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(passkeyRegistrationOptions).toHaveBeenCalledWith(expect.any(Request), "owner", "session-token", options);
  });
  it("refuses incomplete registration and removal inputs", async () => {
    expect((await POST(req({ action: "verify", response: {} }))).status).toBe(400);
    expect((await POST(req({ action: "remove", id: "key" }))).status).toBe(400);
    expect((await POST(req({ ...options, code: "xxxxx" }))).status).toBe(400);
    expect(finishPasskeyRegistration).not.toHaveBeenCalled();
    expect(removePasskey).not.toHaveBeenCalled();
  });
});
