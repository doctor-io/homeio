import { type NextRequest, NextResponse } from "next/server";
import { createRequestId, logServerAction } from "@/lib/server/logging/logger";
import {
  getAuthCookieName,
  haSessionTokensFromCookies,
} from "@/lib/server/modules/auth/cookies";
import { AuthError, lockSession } from "@/lib/server/modules/auth/service";

export const runtime = "nodejs";

/** Puts this session behind the lock screen; only /api/auth/unlock lifts it. */
export async function POST(request: NextRequest) {
  try {
    await lockSession(
      request.cookies.get(getAuthCookieName())?.value,
      haSessionTokensFromCookies(request.cookies.getAll()),
    );
    return NextResponse.json({ ok: true });
  } catch (error) {
    const statusCode = error instanceof AuthError ? error.statusCode : 500;
    logServerAction({
      level: statusCode >= 500 ? "error" : "warn",
      layer: "api",
      action: "auth.lock",
      status: "error",
      requestId: createRequestId(),
      error,
    });
    return NextResponse.json({ error: "Could not lock" }, { status: statusCode });
  }
}
