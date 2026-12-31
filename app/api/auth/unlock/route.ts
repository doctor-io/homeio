import { z } from "zod";
import { type NextRequest, NextResponse } from "next/server";
import {
  createRequestId,
  logServerAction,
  withServerTiming,
} from "@/lib/server/logging/logger";
import {
  getAuthCookieName,
  haSessionTokensFromCookies,
} from "@/lib/server/modules/auth/cookies";
import { AuthError, verifyUnlockPassword } from "@/lib/server/modules/auth/service";
import {
  clearLoginFailures,
  getLoginRateLimitKey,
  isLoginRateLimited,
  recordLoginFailure,
} from "@/lib/server/modules/auth/rate-limit";

export const runtime = "nodejs";

const unlockSchema = z.object({
  password: z.string().min(1),
});

export async function POST(request: NextRequest) {
  const requestId = createRequestId();
  const sessionToken = request.cookies.get(getAuthCookieName())?.value;
  // The lock screen is a real gate now, so guessing its password is throttled like sign-in.
  const rateLimitKey = getLoginRateLimitKey(request, "lock-screen");

  try {
    if (isLoginRateLimited(rateLimitKey)) {
      return NextResponse.json({ error: "Too many attempts. Try again in a few minutes." }, { status: 429 });
    }

    const body = await request.json();
    const parsed = unlockSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        {
          error: "Invalid request payload",
        },
        { status: 400 },
      );
    }

    await withServerTiming(
      {
        layer: "api",
        action: "auth.unlock",
        requestId,
      },
      async () => {
        await verifyUnlockPassword({
          sessionToken,
          haSessionToken: haSessionTokensFromCookies(request.cookies.getAll()),
          password: parsed.data.password,
        });
      },
    );

    clearLoginFailures(rateLimitKey);
    return NextResponse.json({ ok: true });
  } catch (error) {
    const statusCode = error instanceof AuthError ? error.statusCode : 500;
    if (error instanceof AuthError && error.message === "Invalid password") recordLoginFailure(rateLimitKey);

    logServerAction({
      level: statusCode >= 500 ? "error" : "warn",
      layer: "api",
      action: "auth.unlock",
      status: "error",
      requestId,
      error,
    });

    return NextResponse.json(
      {
        error: error instanceof AuthError ? error.message : "Unlock failed",
      },
      { status: statusCode },
    );
  }
}
