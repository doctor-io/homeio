import { z } from "zod";
import { recordSignIn } from "@/lib/server/modules/auth/devices";
import { NextResponse } from "next/server";
import {
  createRequestId,
  logServerAction,
  withServerTiming,
} from "@/lib/server/logging/logger";
import {
  getAuthCookieName,
  getSessionCookieOptions,
} from "@/lib/server/modules/auth/cookies";
import { parsePasskeyOrigin } from "@/lib/shared/contracts/passkeys";
import { AuthError, loginUser } from "@/lib/server/modules/auth/service";
import {
  clearLoginFailures,
  getLoginRateLimitKey,
  type LoginRateLimitKey,
  isLoginRateLimited,
  LOGIN_FAILURE_ALERT_THRESHOLD,
  recordLoginFailure,
} from "@/lib/server/modules/auth/rate-limit";
import { createNotification } from "@/lib/server/modules/notifications/service";
import { SECURITY_NOTIFICATION_TITLE } from "@/lib/shared/contracts/notifications";

export const runtime = "nodejs";

const loginSchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
});

export async function POST(request: Request) {
  const requestId = createRequestId();
  let rateLimitKey: LoginRateLimitKey | null = null;

  try {
    const body = await request.json();
    const parsed = loginSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        {
          error: "Invalid request payload",
        },
        { status: 400 },
      );
    }

    rateLimitKey = getLoginRateLimitKey(request, parsed.data.username);
    if (isLoginRateLimited(rateLimitKey)) {
      void recordSignIn(request, parsed.data.username, "blocked").catch(() => undefined);
      return NextResponse.json(
        {
          error: "Too many login attempts",
        },
        { status: 429 },
      );
    }

    const loginResult = await withServerTiming(
      {
        layer: "api",
        action: "auth.login",
        requestId,
      },
      async () => loginUser(parsed.data),
    );

    // Password was valid regardless of branch — clear the rate-limit counter
    // so a TOTP-required user who later fat-fingers their code on A8 isn't
    // locked out of /api/auth/login itself.
    clearLoginFailures(rateLimitKey);

    if (loginResult.kind === "partial") {
      // Password is already verified. An unavailable passkey must never
      // make the ordinary authenticator or backup-code path unavailable.
      let passkeyAvailable = false;
      if (parsePasskeyOrigin(request.headers.get("origin"))) {
        passkeyAvailable = await import("@/lib/server/modules/auth/passkey-service")
          .then(module => module.hasPasskeyForOrigin(request, loginResult.user.id))
          .catch(() => false);
      }
      return NextResponse.json({
        data: {
          requiresTotp: true,
          partialAuthToken: loginResult.partialAuthToken,
          ...(passkeyAvailable ? { passkeyAvailable: true } : {}),
        },
      });
    }

    void recordSignIn(request, loginResult.user.username, "success").catch(() => undefined);
    const response = NextResponse.json({
      data: {
        id: loginResult.user.id,
        username: loginResult.user.username,
      },
    });

    response.cookies.set(
      getAuthCookieName(),
      loginResult.token,
      getSessionCookieOptions(loginResult.expiresAt, request),
    );

    return response;
  } catch (error) {
    const statusCode = error instanceof AuthError ? error.statusCode : 500;
    if (statusCode === 401 && rateLimitKey) {
      void recordSignIn(request, rateLimitKey.identity, "failed").catch(() => undefined);
      const failures = recordLoginFailure(rateLimitKey);

      // Once, when the lockout threshold is reached — not once per attempt.
      // A wrong password is a typo; five in fifteen minutes is someone trying.
      // Who and from where is exactly what the operator needs to recognise
      // whether it was them; both are read off the key rather than parsed back
      // out of it, which is what the key's shape is for.
      if (failures === LOGIN_FAILURE_ALERT_THRESHOLD) {
        void createNotification({
          title: SECURITY_NOTIFICATION_TITLE,
          body: `${failures} failed attempts for "${rateLimitKey.identity}" from ${rateLimitKey.ip}. Sign-in is now blocked for 15 minutes.`,
          kind: "error",
          category: "security",
        }).catch(() => undefined);
      }
    }

    logServerAction({
      level: statusCode >= 500 ? "error" : "warn",
      layer: "api",
      action: "auth.login",
      status: "error",
      requestId,
      error,
    });

    return NextResponse.json(
      {
        error:
          error instanceof AuthError
            ? error.message
            : "Failed to login",
      },
      { status: statusCode },
    );
  }
}
