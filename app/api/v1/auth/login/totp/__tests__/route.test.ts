import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/server/modules/auth/totp-service", () => ({
  TotpServiceError: class TotpServiceError extends Error {
    code: string;
    statusCode: number;
    publicMessage: string;

    constructor(
      message: string,
      options: {
        code: string;
        statusCode: number;
        publicMessage?: string;
      },
    ) {
      super(message);
      this.name = "TotpServiceError";
      this.code = options.code;
      this.statusCode = options.statusCode;
      this.publicMessage = options.publicMessage ?? message;
    }
  },
  completeTotpLogin: vi.fn(),
}));

vi.mock("@/lib/server/modules/auth/passkey-service", () => ({
  passkeyLoginOptions: vi.fn(), finishPasskeyLogin: vi.fn(),
  PasskeyError: class PasskeyError extends Error { constructor(message: string, readonly status: number) { super(message); } },
}));
import { passkeyLoginOptions, finishPasskeyLogin, PasskeyError } from "@/lib/server/modules/auth/passkey-service";

import { POST } from "@/app/api/v1/auth/login/totp/route";
import {
  TotpServiceError,
  completeTotpLogin,
} from "@/lib/server/modules/auth/totp-service";

const buildRequest = (body: unknown, init: RequestInit = {}) =>
  new Request("http://localhost/api/v1/auth/login/totp", {
    method: "POST",
    headers: { "content-type": "application/json", ...(init.headers ?? {}) },
    body: typeof body === "string" ? body : JSON.stringify(body),
    ...init,
  });

const VALID_BODY = {
  partialAuthToken: "partial.user-1.99999999.deadbeef",
  code: "123456",
};

beforeEach(() => {
  vi.mocked(completeTotpLogin).mockReset();
});

describe("POST /api/v1/auth/login/totp", () => {
  it("returns 400 for a malformed JSON body", async () => {
    const response = await POST(buildRequest("{not json"));
    expect(response.status).toBe(400);
    expect(vi.mocked(completeTotpLogin)).not.toHaveBeenCalled();
  });

  it("returns 400 when fields are missing", async () => {
    const response = await POST(buildRequest({ code: "123456" }));
    expect(response.status).toBe(400);
    expect(vi.mocked(completeTotpLogin)).not.toHaveBeenCalled();
  });

  it("sets a session cookie and returns the user on success", async () => {
    vi.mocked(completeTotpLogin).mockResolvedValueOnce({
      sessionToken: "session-token",
      sessionExpiresAt: new Date(Date.now() + 3600_000),
      user: { id: "user-1", username: "admin" },
    });

    const response = await POST(buildRequest(VALID_BODY));
    expect(response.status).toBe(200);

    const cookie = response.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("homeio_session=session-token");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).not.toContain("Secure");

    const json = (await response.json()) as {
      data: { id: string; username: string };
    };
    expect(json.data).toEqual({ id: "user-1", username: "admin" });

    expect(vi.mocked(completeTotpLogin)).toHaveBeenCalledWith({
      partialAuthToken: VALID_BODY.partialAuthToken,
      code: VALID_BODY.code,
    });
  });

  it("sets a Secure cookie when the proxy reports https", async () => {
    vi.mocked(completeTotpLogin).mockResolvedValueOnce({
      sessionToken: "session-token",
      sessionExpiresAt: new Date(Date.now() + 3600_000),
      user: { id: "user-1", username: "admin" },
    });

    const response = await POST(
      buildRequest(VALID_BODY, { headers: { "x-forwarded-proto": "https" } }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie") ?? "").toContain("Secure");
  });

  it("maps partial_auth_expired to 401 without setting a cookie", async () => {
    vi.mocked(completeTotpLogin).mockRejectedValueOnce(
      new TotpServiceError("Partial-auth token is invalid or expired", {
        code: "partial_auth_expired",
        statusCode: 401,
      }),
    );

    const response = await POST(buildRequest(VALID_BODY));
    expect(response.status).toBe(401);
    expect(response.headers.get("set-cookie")).toBeNull();

    const json = (await response.json()) as { code: string };
    expect(json.code).toBe("partial_auth_expired");
  });

  it("maps invalid_totp to 401 without setting a cookie", async () => {
    vi.mocked(completeTotpLogin).mockRejectedValueOnce(
      new TotpServiceError("Invalid verification code", {
        code: "invalid_totp",
        statusCode: 401,
      }),
    );

    const response = await POST(buildRequest(VALID_BODY));
    expect(response.status).toBe(401);
    expect(response.headers.get("set-cookie")).toBeNull();

    const json = (await response.json()) as { code: string };
    expect(json.code).toBe("invalid_totp");
  });

  it("maps too_many_attempts to 429 (brute-force guard tripped)", async () => {
    vi.mocked(completeTotpLogin).mockRejectedValueOnce(
      new TotpServiceError("Too many failed attempts", {
        code: "too_many_attempts",
        statusCode: 429,
      }),
    );

    const response = await POST(buildRequest(VALID_BODY));
    expect(response.status).toBe(429);
    expect(response.headers.get("set-cookie")).toBeNull();

    const json = (await response.json()) as { code: string };
    expect(json.code).toBe("too_many_attempts");
  });

  it("maps partial_auth_consumed to 401 (token already used)", async () => {
    vi.mocked(completeTotpLogin).mockRejectedValueOnce(
      new TotpServiceError("Partial-auth token already used", {
        code: "partial_auth_consumed",
        statusCode: 401,
      }),
    );

    const response = await POST(buildRequest(VALID_BODY));
    expect(response.status).toBe(401);
    expect(response.headers.get("set-cookie")).toBeNull();

    const json = (await response.json()) as { code: string };
    expect(json.code).toBe("partial_auth_consumed");
  });

  it("returns 500 with a generic message for unexpected errors", async () => {
    vi.mocked(completeTotpLogin).mockRejectedValueOnce(
      new Error("database is down"),
    );

    const response = await POST(buildRequest(VALID_BODY));
    expect(response.status).toBe(500);

    const json = (await response.json()) as { error: string; code?: string };
    expect(json.error).not.toContain("database is down");
    expect(json.code).toBeUndefined();
  });
});

describe("passkey alternative on the partial-auth endpoint", () => {
  const assertion = { id: "key", rawId: "key", type: "public-key", clientExtensionResults: {},
    response: { authenticatorData: "auth", clientDataJSON: "data", signature: "sig" } };
  it("issues options without a session cookie", async () => {
    vi.mocked(passkeyLoginOptions).mockResolvedValueOnce({ challenge: "c" } as never);
    const response = await POST(buildRequest({ action: "passkey-options", partialAuthToken: "pat" }));
    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).toBeNull();
  });
  it("sets a cookie only after passkey verification succeeds", async () => {
    vi.mocked(finishPasskeyLogin).mockResolvedValueOnce({ token: "session-token", expiresAt: new Date(Date.now() + 3600_000), user: { id: "user", username: "admin" } });
    const response = await POST(buildRequest({ action: "passkey-verify", partialAuthToken: "pat", response: assertion }));
    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).toContain("homeio_session=session-token");
    expect(completeTotpLogin).not.toHaveBeenCalled();
  });
  it("fails closed without cookie if verification fails", async () => {
    vi.mocked(finishPasskeyLogin).mockRejectedValueOnce(new PasskeyError("Could not verify the passkey.", 401));
    const response = await POST(buildRequest({ action: "passkey-verify", partialAuthToken: "pat", response: assertion }));
    expect(response.status).toBe(401);
    expect(response.headers.get("set-cookie")).toBeNull();
  });
  it("prevents parallel TOTP and passkey exchanges for the same partial token", async () => {
    let unblock!: () => void;
    vi.mocked(finishPasskeyLogin).mockImplementationOnce(async () => {
      await new Promise<void>(resolve => { unblock = resolve; });
      return { token: "session-token", expiresAt: new Date(Date.now() + 3600_000), user: { id: "user", username: "admin" } };
    });
    const first = POST(buildRequest({ action: "passkey-verify", partialAuthToken: "parallel", response: assertion }));
    await vi.waitFor(() => expect(unblock).toBeDefined());
    try {
      const second = await POST(buildRequest({ partialAuthToken: "parallel", code: "123456" }));
      expect(second.status).toBe(409);
      expect(second.headers.get("set-cookie")).toBeNull();
    } finally { unblock(); await first; }
  });
});
