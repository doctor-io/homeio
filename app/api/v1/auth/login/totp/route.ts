import { NextResponse } from "next/server";
import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import { createHash } from "node:crypto";
import { recordSignIn } from "@/lib/server/modules/auth/devices";
import { z } from "zod";
import { authenticationResponseSchema, readAuthJson, isPasskeyJsonRequest } from "@/lib/server/modules/auth/passkey-input";

import {
  createRequestId,
  logServerAction,
  withServerTiming,
} from "@/lib/server/logging/logger";
import {
  getAuthCookieName,
  getSessionCookieOptions,
} from "@/lib/server/modules/auth/cookies";
import {
  TotpServiceError,
  completeTotpLogin,
} from "@/lib/server/modules/auth/totp-service";

export const runtime = "nodejs";

// This route is intentionally unauthenticated — the caller has not yet
// completed login. The architecture test in
// app/api/v1/__tests__/auth-architecture.test.ts allowlists this path.
// Do NOT call requireApiSession() here.

const passkeySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("passkey-options"), partialAuthToken: z.string().min(1).max(512) }),
  z.object({ action: z.literal("passkey-verify"), partialAuthToken: z.string().min(1).max(512), response: authenticationResponseSchema }),
]);
// Keep TOTP and passkey completion mutually exclusive for the same partial token.
const exchanging = new Set<string>();
class PasskeyLoginError extends Error { constructor(message: string, readonly status: number) { super(message); } }
const loginTotpSchema = z.object({
  partialAuthToken: z.string().min(1).max(512),
  code: z.string().trim().min(1).max(32),
});

export async function POST(request: Request) {
  const requestId = createRequestId();

  let body: unknown;
  try {
    body = await readAuthJson(request);
  } catch {
    return NextResponse.json(
      { error: "Invalid request payload" },
      { status: 400 },
    );
  }

  const passkey = passkeySchema.safeParse(body);
  if (passkey.success && !isPasskeyJsonRequest(request)) return NextResponse.json({ error: "Invalid request payload" }, { status: 400, headers: { "Cache-Control": "no-store" } });
  if (passkey.success && passkey.data.action === "passkey-options") {
    const { passkeyLoginOptions, PasskeyError } = await import("@/lib/server/modules/auth/passkey-service");
    try {
      return NextResponse.json({ data: await passkeyLoginOptions(request, passkey.data.partialAuthToken) }, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      return NextResponse.json({ error: error instanceof PasskeyError ? error.message : "Passkey unavailable" }, { status: error instanceof PasskeyError ? error.status : 500 });
    }
  }
  const parsed = loginTotpSchema.safeParse(body);
  if (!parsed.success && !passkey.success) {
    return NextResponse.json(
      { error: "Invalid request payload" },
      { status: 400 },
    );
  }

  const token = passkey.success ? passkey.data.partialAuthToken : parsed.data!.partialAuthToken;
  const exchangeKey = createHash("sha256").update(token).digest("hex");
  if (exchanging.has(exchangeKey)) return NextResponse.json({ error: "Sign-in already in progress" }, { status: 409 });
  if (exchanging.size >= 256) return NextResponse.json({ error: "Too many sign-ins" }, { status: 429 });
  exchanging.add(exchangeKey);
  try {
    const data = await withServerTiming(
      {
        layer: "api",
        action: "auth.login.totp",
        requestId,
      },
      async () => {
        if (passkey.success && passkey.data.action === "passkey-verify") {
          const { finishPasskeyLogin, PasskeyError } = await import("@/lib/server/modules/auth/passkey-service");
          try {
            const session = await finishPasskeyLogin(request, token, passkey.data.response as AuthenticationResponseJSON);
            return { sessionToken: session.token, sessionExpiresAt: session.expiresAt, user: session.user };
          } catch (error) {
            if (error instanceof PasskeyError) throw new PasskeyLoginError(error.message, error.status);
            throw error;
          }
        }
        return completeTotpLogin(parsed.data!);
      },
    );

    void recordSignIn(request, data.user.username, "success").catch(() => undefined);
    const response = NextResponse.json({
      data: {
        id: data.user.id,
        username: data.user.username,
      },
    }, { headers: { "Cache-Control": "no-store" } });

    response.cookies.set(
      getAuthCookieName(),
      data.sessionToken,
      getSessionCookieOptions(data.sessionExpiresAt, request),
    );

    return response;
  } catch (error) {
    if (error instanceof PasskeyLoginError) return NextResponse.json({ error: error.message }, { status: error.status, headers: { "Cache-Control": "no-store" } });
    if (error instanceof TotpServiceError) {
      logServerAction({
        level: "warn",
        layer: "api",
        action: "auth.login.totp",
        status: "error",
        requestId,
        error,
        meta: { code: error.code },
      });
      return NextResponse.json(
        { error: error.publicMessage, code: error.code },
        { status: error.statusCode },
      );
    }

    logServerAction({
      level: "error",
      layer: "api",
      action: "auth.login.totp",
      status: "error",
      requestId,
      error,
    });
    return NextResponse.json(
      { error: "Failed to complete two-factor login" },
      { status: 500 },
    );
  } finally {
    exchanging.delete(exchangeKey);
  }
}
