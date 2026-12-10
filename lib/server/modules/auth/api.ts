import "server-only";

import { NextResponse } from "next/server";
import { getAuthCookieName } from "@/lib/server/modules/auth/cookies";
import { authenticateSession } from "@/lib/server/modules/auth/service";
import { touchSession } from "@/lib/server/modules/auth/devices";
import { isElevated } from "@/lib/server/modules/auth/elevation";

export type ApiSession = NonNullable<Awaited<ReturnType<typeof authenticateSession>>>;

export type ApiSessionResult =
  | {
      session: ApiSession;
      response: null;
    }
  | {
      session: null;
      response: NextResponse;
    };

function parseCookies(headerValue: string | null) {
  const cookies: Record<string, string> = {};
  if (!headerValue) return cookies;

  for (const segment of headerValue.split(";")) {
    const [rawKey, ...rawValueParts] = segment.split("=");
    const key = rawKey?.trim();
    if (!key) continue;

    const rawValue = rawValueParts.join("=").trim();
    if (!rawValue) continue;

    try {
      cookies[key] = decodeURIComponent(rawValue);
    } catch {
      cookies[key] = rawValue;
    }
  }

  return cookies;
}

export function getSessionTokenFromRequest(request: Request) {
  const cookies = parseCookies(request.headers.get("cookie"));
  return cookies[getAuthCookieName()] ?? null;
}

function unauthorized() {
  return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
}

/** Authenticates a request by its session cookie. */
export async function requireApiSession(request: Request): Promise<ApiSessionResult> {
  const session = await authenticateSession(getSessionTokenFromRequest(request));
  if (session?.locked) {
    // The lock screen is up: nothing answers until /api/auth/unlock gets the password.
    return {
      session: null,
      response: NextResponse.json({ error: "Homeio is locked", code: "session_locked" }, { status: 423 }),
    };
  }
  if (session) {
    touchSession(session.sessionId, request);
    return { session, response: null };
  }
  return { session: null, response: unauthorized() };
}

/**
 * Refuses a request that has not re-authenticated recently.
 *
 * Layered on top of {@link requireApiSession} rather than replacing it: a
 * caller needs a valid session *and* a fresh answer to "prove it is you". The
 * session says who; the elevation says you meant this one.
 */
export async function requireElevatedSession(request: Request): Promise<ApiSessionResult> {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession;

  if (!isElevated(getSessionTokenFromRequest(request))) {
    return {
      session: null,
      response: NextResponse.json(
        {
          error: "This action needs your password again",
          code: "elevation_required",
        },
        { status: 403 },
      ),
    };
  }

  return apiSession;
}
