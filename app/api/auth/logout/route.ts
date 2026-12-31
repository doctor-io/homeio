import { type NextRequest, NextResponse } from "next/server";
import {
  createRequestId,
  withServerTiming,
} from "@/lib/server/logging/logger";
import {
  getAuthCookieName,
  getExpiredSessionCookieOptions,
  getHaSessionCookieName,
  haSessionTokensFromCookies,
} from "@/lib/server/modules/auth/cookies";
import { logoutSession } from "@/lib/server/modules/auth/service";
import { revokeElevation } from "@/lib/server/modules/auth/elevation";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const requestId = createRequestId();
  const sessionToken = request.cookies.get(getAuthCookieName())?.value;
  const haSessionTokens = haSessionTokensFromCookies(request.cookies.getAll());

  await withServerTiming(
    {
      layer: "api",
      action: "auth.logout",
      requestId,
    },
    async () => {
      await logoutSession(sessionToken, haSessionTokens);
      // A session that ends takes its privileges with it. Otherwise the next
      // person to sign in on this machine inherits whatever window the last
      // one had left open.
      revokeElevation(sessionToken);
      for (const token of haSessionTokens) revokeElevation(token);
      return Promise.resolve();
    },
  );

  const response = NextResponse.json({
    ok: true,
  });

  response.cookies.set(
    getAuthCookieName(),
    "",
    getExpiredSessionCookieOptions(request),
  );
  response.cookies.set(
    getHaSessionCookieName(),
    "",
    getExpiredSessionCookieOptions(request),
  );

  return response;
}
