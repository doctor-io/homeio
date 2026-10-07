import { type NextRequest, NextResponse } from "next/server";
import {
  clearLoginFailures,
  getLoginRateLimitKey,
  isLoginRateLimited,
  recordLoginFailure,
} from "@/lib/server/modules/auth/rate-limit";
import {
  checkShareLinkPassword,
  findOpenShareLink,
  shareUnlockCookieName,
  shareUnlockValue,
} from "@/lib/server/modules/files/share-links";

export const runtime = "nodejs";

// The password form on /s/<token> posts here. The right password earns a
// cookie for this link only; wrong guesses are counted like sign-in attempts.

export async function POST(request: NextRequest, context: { params: Promise<{ token: string }> }) {
  const { token } = await context.params;
  const back = new URL(`/s/${token}`, request.url);
  const link = await findOpenShareLink(token);
  if (!link || link.passwordHash === null) return NextResponse.redirect(back, 303);

  const key = getLoginRateLimitKey(request, `share:${token}`);
  if (isLoginRateLimited(key)) {
    back.searchParams.set("error", "wait");
    return NextResponse.redirect(back, 303);
  }

  const form = await request.formData().catch(() => null);
  const password = form?.get("password");
  if (typeof password !== "string" || !(await checkShareLinkPassword(link, password))) {
    recordLoginFailure(key);
    back.searchParams.set("error", "wrong");
    return NextResponse.redirect(back, 303);
  }

  clearLoginFailures(key);
  const response = NextResponse.redirect(back, 303);
  response.cookies.set(shareUnlockCookieName(token), shareUnlockValue(link), {
    httpOnly: true,
    sameSite: "lax",
    secure: request.nextUrl.protocol === "https:",
    path: "/",
    maxAge: 60 * 60 * 24,
  });
  return response;
}
