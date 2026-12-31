import "server-only";

import { serverEnv } from "@/lib/server/env";
import {
  AUTH_SESSION_COOKIE_NAME,
  HA_SESSION_COOKIE_NAME,
} from "@/lib/shared/auth/session";

export function getAuthCookieName() {
  return serverEnv.HOMEIO_SESSION_COOKIE_NAME ?? AUTH_SESSION_COOKIE_NAME;
}

function isSecureRequest(request: Request): boolean {
  const forwarded = request.headers.get("x-forwarded-proto");
  if (forwarded) return forwarded === "https";
  return new URL(request.url).protocol === "https:";
}

export function getSessionCookieOptions(expiresAt: Date, request: Request) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: isSecureRequest(request),
    path: "/",
    expires: expiresAt,
  };
}

export function getExpiredSessionCookieOptions(request: Request) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: isSecureRequest(request),
    path: "/",
    expires: new Date(0),
  };
}

/**
 * Portable paired-computer cookie name. Instance-scoped exactly like the
 * ordinary session cookie (two lab nodes on one host must not overwrite
 * each other's), but readers accept every instance variant: after a
 * switch the cookie that matters was set by the other computer.
 */
export function getHaSessionCookieName() {
  const scoped = serverEnv.HOMEIO_SESSION_COOKIE_NAME;
  if (!scoped) return HA_SESSION_COOKIE_NAME;
  const suffix = scoped.startsWith(AUTH_SESSION_COOKIE_NAME)
    ? scoped.slice(AUTH_SESSION_COOKIE_NAME.length)
    : `_${scoped}`;
  return `${HA_SESSION_COOKIE_NAME}${suffix}`;
}

const HA_COOKIE_NAME = /^homeio_session_ha(_[A-Za-z0-9_-]{1,64})?$/;

export function haSessionTokensFromCookies(
  cookies: Iterable<{ name: string; value: string }>,
): string[] {
  const tokens: string[] = [];
  for (const cookie of cookies) {
    if (HA_COOKIE_NAME.test(cookie.name) && cookie.value) tokens.push(cookie.value);
  }
  return tokens;
}

export function haSessionTokensFromHeader(header: string | null | undefined): string[] {
  if (!header) return [];
  const cookies: { name: string; value: string }[] = [];
  for (const segment of header.split(";")) {
    const [rawKey, ...rawValue] = segment.split("=");
    const name = rawKey?.trim();
    if (!name) continue;
    const value = rawValue.join("=").trim();
    try {
      cookies.push({ name, value: decodeURIComponent(value) });
    } catch {
      cookies.push({ name, value });
    }
  }
  return haSessionTokensFromCookies(cookies);
}

type CookieSetter = {
  cookies: {
    set: (
      name: string,
      value: string,
      options: ReturnType<typeof getSessionCookieOptions>,
    ) => void;
  };
};

/** Set the local session cookie and, when paired, the portable one. */
export function setSessionCookies(
  response: CookieSetter,
  request: Request,
  session: { token: string; haToken?: string | null; expiresAt: Date },
) {
  response.cookies.set(
    getAuthCookieName(),
    session.token,
    getSessionCookieOptions(session.expiresAt, request),
  );
  if (session.haToken) {
    response.cookies.set(
      getHaSessionCookieName(),
      session.haToken,
      getSessionCookieOptions(session.expiresAt, request),
    );
  }
}
