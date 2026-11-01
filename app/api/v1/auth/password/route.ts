import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { changePassword } from "@/lib/server/modules/auth/devices";
import {
  clearLoginFailures,
  getLoginRateLimitKey,
  isLoginRateLimited,
  recordLoginFailure,
} from "@/lib/server/modules/auth/rate-limit";
import { AuthError } from "@/lib/server/modules/auth/service";

export const runtime = "nodejs";

const schema = z.object({ currentPassword: z.string().min(1), newPassword: z.string().min(1) });

/**
 * POST /api/v1/auth/password { currentPassword, newPassword } — every other
 * device is signed out. Wrong guesses count against the sign-in rate limit.
 */
export async function POST(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request payload" }, { status: 400 });

  const key = getLoginRateLimitKey(request, apiSession.session.username);
  if (isLoginRateLimited(key)) return NextResponse.json({ error: "Too many attempts. Try again in 15 minutes." }, { status: 429 });
  try {
    await changePassword({ userId: apiSession.session.userId, currentSessionId: apiSession.session.sessionId, ...parsed.data });
    clearLoginFailures(key);
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    if (!(error instanceof AuthError)) throw error;
    if (error.statusCode === 401) recordLoginFailure(key);
    return NextResponse.json({ error: error.message }, { status: error.statusCode });
  }
}
