import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionTokenFromRequest, requireApiSession } from "@/lib/server/modules/auth/api";
import {
  clearLoginFailures,
  getLoginRateLimitKey,
  isLoginRateLimited,
  recordLoginFailure,
} from "@/lib/server/modules/auth/rate-limit";
import { AuthError, verifyUnlockPassword } from "@/lib/server/modules/auth/service";
import { confirmTotpCode, hasTotpEnabled } from "@/lib/server/modules/auth/totp-service";
import {
  isRootAccount,
  readTerminalAccount,
  setTerminalAccount,
  TerminalAccountError,
} from "@/lib/server/modules/terminal/account";

export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "no-store" } as const;

const putSchema = z.object({
  account: z.string().trim().min(1).max(64),
  password: z.string().optional(),
  code: z.string().max(20).optional(),
});

export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const needsCode = await hasTotpEnabled(apiSession.session.userId);
  return NextResponse.json({ data: await readTerminalAccount(needsCode) }, { headers: NO_STORE });
}

/**
 * PUT { account, password?, code? }. Moving the Terminal to root asks for the
 * Homeio password and, with 2FA on, the authenticator code, every time: the
 * five-minute "confirm it's you" grace does not cover it. Throttled on the
 * sign-in counter, like the other places that take the password.
 */
export async function PUT(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const { userId, username } = apiSession.session;

  const parsed = putSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request payload" }, { status: 400 });
  }
  const { account, password, code } = parsed.data;

  if (await isRootAccount(account)) {
    const rateLimitKey = getLoginRateLimitKey(request, username);
    if (isLoginRateLimited(rateLimitKey)) {
      return NextResponse.json({ error: "Too many attempts. Try again later.", code: "rate_limited" }, { status: 429 });
    }
    try {
      await verifyUnlockPassword({ sessionToken: getSessionTokenFromRequest(request), password: password ?? "" });
    } catch (error) {
      recordLoginFailure(rateLimitKey);
      const status = error instanceof AuthError ? error.statusCode : 500;
      return NextResponse.json({ error: status === 500 ? "The password couldn’t be checked" : "Wrong password", code: "invalid_password" }, { status });
    }
    if (!(await confirmTotpCode(userId, code ?? ""))) {
      recordLoginFailure(rateLimitKey);
      return NextResponse.json({ error: "Wrong code", code: "invalid_totp" }, { status: 401 });
    }
    clearLoginFailures(rateLimitKey);
  }

  try {
    await setTerminalAccount(account);
  } catch (error) {
    if (error instanceof TerminalAccountError) {
      return NextResponse.json({ error: error.message, code: "terminal_account" }, { status: 400 });
    }
    throw error;
  }
  return NextResponse.json({ data: await readTerminalAccount(await hasTotpEnabled(userId)) }, { headers: NO_STORE });
}
