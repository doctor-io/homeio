import {
  AUTH_SESSION_COOKIE_NAME,
  isSessionExpired,
  parseHaSessionToken,
  parseSessionToken,
} from "@/lib/shared/auth/session";
import { CROSS_ORIGIN_ERROR, isSameOriginRequest } from "@/lib/server/http/same-origin";
import { type NextRequest, NextResponse } from "next/server";

const DEMO_MODE = process.env.DEMO_MODE === "true";
// Instance-scoped session cookie (see HOMEIO_SESSION_COOKIE_NAME): two
// nodes on one host with different ports must not overwrite each other's
// session. Must match getAuthCookieName() in the route handlers.
const SESSION_COOKIE_NAME =
  process.env.HOMEIO_SESSION_COOKIE_NAME &&
  /^[A-Za-z0-9_-]{1,64}$/.test(process.env.HOMEIO_SESSION_COOKIE_NAME)
    ? process.env.HOMEIO_SESSION_COOKIE_NAME
    : AUTH_SESSION_COOKIE_NAME;
const MUTATING_METHODS = new Set(["POST", "PUT", "DELETE", "PATCH"]);

const PUBLIC_ROUTES = new Set(["/login", "/register"]);
const RECOVERY_ROUTES = new Set(["/updating"]);
// Whether any account exists changes once in an install's life, at the first
// registration, so a "yes" is kept for a minute. A "no" is kept only briefly:
// the first account must be seen at once, or its owner would be sent back to
// /register with their new session cleared.
const AUTH_STATUS_WITH_USERS_CACHE_MS = 60_000;
const AUTH_STATUS_WITHOUT_USERS_CACHE_MS = 5_000;
let authStatusCache:
  | {
      hasUsers: boolean;
      expiresAt: number;
    }
  | null = null;
// Visitors arriving together share one lookup. Each lookup is an HTTP request
// back into this server and a database query; one per visitor exhausted the
// connection pool under load.
let authStatusInFlight: Promise<boolean> | null = null;

export function resetAuthStatusCacheForTests() {
  authStatusCache = null;
  authStatusInFlight = null;
}

function isPublicApiRoute(pathname: string) {
  return (
    pathname === "/api/health" ||
    pathname === "/api/auth/login" ||
    pathname === "/api/auth/register" ||
    pathname === "/api/auth/status" ||
    // Second leg of the TOTP login flow. Caller has no session cookie yet —
    // only a short-lived partial-auth token. Route handler validates that
    // token itself; do not gate it on a session.
    pathname === "/api/v1/auth/login/totp" ||
    // M4: a phone spending a pairing code has no session cookie — that is what
    // the code buys it. The route handler decides whether the code is real,
    // unspent and unexpired; the proxy has no database and cannot.
    pathname === "/api/v1/auth/pairing/claim" ||
    pathname === "/api/v1/logs" ||
    // AI assistants (MCP) present their own key, checked by the route.
    pathname === "/api/mcp" ||
    // Routes for people without a session, each checking its own permission:
    // share links hold a token, the wizard's restore refuses once an account exists.
    pathname.startsWith("/api/public/")
  );
}

function isStaticRoute(pathname: string) {
  return (
    pathname.startsWith("/_next/") ||
    pathname.startsWith("/images/") ||
    pathname === "/favicon.ico" ||
    pathname === "/icon.svg" ||
    pathname === "/apple-icon.png" ||
    /\.[a-zA-Z0-9]+$/.test(pathname)
  );
}

async function signPayloadEdge(payload: string, secret: string) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );

  const signatureBuffer = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(payload),
  );

  return Array.from(new Uint8Array(signatureBuffer))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function safeEqual(left: string, right: string) {
  if (left.length !== right.length) return false;

  let mismatch = 0;
  for (let i = 0; i < left.length; i += 1) {
    mismatch |= left.charCodeAt(i) ^ right.charCodeAt(i);
  }

  return mismatch === 0;
}

export async function verifySessionTokenInMiddleware(
  sessionToken: string | undefined,
  secret = process.env.AUTH_SESSION_SECRET ?? "dev-session-secret-change-me",
) {
  if (!sessionToken) return false;

  const parsed = parseSessionToken(sessionToken);
  if (!parsed) return false;
  if (isSessionExpired(parsed.expiresAtEpochSeconds)) return false;

  const expected = await signPayloadEdge(parsed.payload, secret);
  return safeEqual(expected, parsed.signature);
}

/**
 * The URL for asking this server something from inside the proxy.
 *
 * Behind a tunnel or TLS proxy, `x-forwarded-proto: https` makes `request.url`
 * say https, but this server only speaks plain HTTP: the lookup fails.
 */
function selfUrl(path: string, request: NextRequest) {
  const url = new URL(path, request.url);
  url.protocol = "http:";
  return url;
}

async function isSessionLive(request: NextRequest) {
  try {
    const response = await fetch(selfUrl("/api/auth/me", request), {
      headers: { cookie: request.headers.get("cookie") ?? "" },
      cache: "no-store",
    });
    return response.status !== 401;
  } catch {
    // Can't tell: keep the old behaviour and trust the signature.
    return true;
  }
}

async function hasUsersInDb(request: NextRequest, { fresh = false } = {}) {
  if (!fresh && authStatusCache && authStatusCache.expiresAt > Date.now()) {
    return authStatusCache.hasUsers;
  }

  authStatusInFlight ??= lookUpHasUsers(request).finally(() => {
    authStatusInFlight = null;
  });
  return authStatusInFlight;
}

async function lookUpHasUsers(request: NextRequest) {
  try {
    const response = await fetch(selfUrl("/api/auth/status", request), {
      method: "GET",
      cache: "no-store",
    });

    if (!response.ok) {
      throw new Error("Auth status request failed");
    }

    const json = (await response.json()) as {
      data?: {
        hasUsers?: boolean;
      };
    };

    const hasUsers = typeof json.data?.hasUsers === "boolean" ? json.data.hasUsers : false;
    authStatusCache = {
      hasUsers,
      expiresAt:
        Date.now() + (hasUsers ? AUTH_STATUS_WITH_USERS_CACHE_MS : AUTH_STATUS_WITHOUT_USERS_CACHE_MS),
    };
    return hasUsers;
  } catch {
    if (authStatusCache) {
      return authStatusCache.hasUsers;
    }

    // Not knowing is not the same as knowing there is nobody. Answering `false`
    // here says "fresh install": the visitor is sent to registration, and an
    // authenticated one has their session cookie cleared on the way — a
    // momentary database or network hiccup logging everyone out and offering
    // the machine up for registration. Assuming accounts exist costs a real
    // fresh install one redirect to /login; the other way costs a running
    // install its sessions.
    return true;
  }
}

function getAuthEntryPath(hasUsers: boolean) {
  return hasUsers ? "/login" : "/register";
}

function clearSessionCookie(response: NextResponse) {
  response.cookies.set({
    name: SESSION_COOKIE_NAME,
    value: "",
    path: "/",
    expires: new Date(0),
  });
  return response;
}

/**
 * Nothing this middleware touches may sit in a shared cache.
 *
 * Homeio is commonly published through a tunnel or a CDN — the docs recommend
 * exactly that — and a cache in front of it has already broken Homeio twice.
 *
 * One, configured to "cache everything", served a six-day-old copy of the
 * desktop shell to every visitor: the origin answered `307 -> /login`, the edge
 * answered a stale 200 whose script and stylesheet hashes had been replaced by
 * the next update, so eleven of its fourteen assets 404'd and the page sat
 * unstyled on "Loading session…" forever. An app that ships an updater cannot
 * leave that to a proxy's defaults: every release changes those hashes.
 *
 * The other kept a redirect. An install that was briefly empty answers
 * `307 -> /register`; once that is cached, every later visitor is sent to
 * registration no matter how many accounts exist, and the session cookie they
 * just earned is thrown away on the way back. Incognito does not help, nor
 * does another browser or another device: the cache is upstream of all of them,
 * which is exactly what makes it look like a server-side bug.
 *
 * Immutable assets are unaffected — `_next/static` never reaches this
 * middleware, by the matcher below — so they keep the long-lived caching that
 * makes them worth caching.
 */
function withoutSharedCaching(response: NextResponse) {
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

const PHOTOS_THUMBNAIL = /^\/api\/v1\/photos\/(faces\/)?[0-9a-f-]{36}\/thumb$/;

/**
 * A thumbnail in Files or Photos keeps the `private` header its route sets: its
 * address changes with the picture. Only when the request goes on to that route:
 * a redirect or a refusal answered here is never cached.
 */
function isPassedOnThumbnail(request: NextRequest, response: NextResponse) {
  const { pathname, searchParams } = request.nextUrl;
  return (
    ((pathname === "/api/v1/files/asset" && searchParams.has("thumb")) || PHOTOS_THUMBNAIL.test(pathname)) &&
    response.headers.get("x-middleware-next") === "1"
  );
}

export async function proxy(request: NextRequest) {
  const response = await route(request);

  // Static files are the exception: they carry no session, they change name when
  // they change content, and caching them is the whole point of putting a CDN in
  // front of anything. Thumbnails are the other, for the browser's cache alone.
  if (isStaticRoute(request.nextUrl.pathname) || isPassedOnThumbnail(request, response)) return response;
  return withoutSharedCaching(response);
}

async function route(request: NextRequest) {
  const pathname = request.nextUrl.pathname;

  // First, before a path ending like a file name is let through. The public
  // routes stay open: none of them acts on the session cookie.
  if (MUTATING_METHODS.has(request.method) && !isPublicApiRoute(pathname) && !isSameOriginRequest(request.headers)) {
    return NextResponse.json(CROSS_ORIGIN_ERROR, { status: 403 });
  }

  if (isStaticRoute(pathname)) {
    return NextResponse.next();
  }

  if (isPublicApiRoute(pathname)) {
    return NextResponse.next();
  }

  // Straight through, and deliberately not in PUBLIC_ROUTES: that branch sends
  // an unauthenticated visitor to /login, which is every phone arriving with a
  // pairing code, and sends an authenticated one to /, which would silently
  // skip claiming. The page spends the code and redirects itself.
  if (pathname === "/pair") {
    return NextResponse.next();
  }

  // A share link's page, for people without an account.
  if (pathname.startsWith("/s/")) {
    return NextResponse.next();
  }

  if (
    DEMO_MODE &&
    MUTATING_METHODS.has(request.method) &&
    pathname.startsWith("/api/v1/")
  ) {
    return NextResponse.json(
      { error: "This action is not available in demo mode." },
      { status: 403 },
    );
  }

  const sessionToken = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  const isAuthenticated = await verifySessionTokenInMiddleware(sessionToken);
  // Portable paired-computer cookie: signed by the other computer's node
  // identity, which this proxy cannot verify (no trust records at the
  // edge). Its shape only earns a live check / handler decision below —
  // the route handler verifies the signature and the session row.
  const hasHaSessionCookie = request.cookies
    .getAll()
    .some((cookie) => {
      if (!/^homeio_session_ha(_[A-Za-z0-9_-]{1,64})?$/.test(cookie.name)) return false;
      const parsed = parseHaSessionToken(cookie.value);
      return parsed !== null && !isSessionExpired(parsed.expiresAtEpochSeconds);
    });

  if (PUBLIC_ROUTES.has(pathname)) {
    const cached = await hasUsersInDb(request);
    const hasUsers = cached || (isAuthenticated && (await hasUsersInDb(request, { fresh: true })));
    const expectedPublicPath = getAuthEntryPath(hasUsers);

    if (!isAuthenticated && hasHaSessionCookie && hasUsers && (await isSessionLive(request))) {
      return NextResponse.redirect(new URL("/", request.url));
    }

    if (isAuthenticated) {
      if (!hasUsers) {
        if (pathname === "/register") {
          return clearSessionCookie(NextResponse.next());
        }

        return clearSessionCookie(
          NextResponse.redirect(new URL("/register", request.url)),
        );
      }

      // The signature alone can't tell that the session was deleted (signed out
      // elsewhere, database reset). Sending such a cookie to / would bounce
      // / -> /login -> / forever, so on the login pages ask the database.
      if (!(await isSessionLive(request))) {
        return clearSessionCookie(
          pathname === expectedPublicPath
            ? NextResponse.next()
            : NextResponse.redirect(new URL(expectedPublicPath, request.url)),
        );
      }

      return NextResponse.redirect(new URL("/", request.url));
    }

    if (pathname !== expectedPublicPath) {
      return NextResponse.redirect(new URL(expectedPublicPath, request.url));
    }

    return NextResponse.next();
  }

  if (RECOVERY_ROUTES.has(pathname)) {
    return NextResponse.next();
  }

  if (isAuthenticated) {
    // A session and "nobody here" from the cache: registration has just made
    // the account and signed it in, inside the cache's window. Ask again rather
    // than throw away the session the first-run wizard is about to use.
    const hasUsers = (await hasUsersInDb(request)) || (await hasUsersInDb(request, { fresh: true }));

    if (!hasUsers) {
      if (pathname.startsWith("/api/")) {
        if (pathname === "/api/auth/me") {
          const response = NextResponse.json(
            {
              error: "Unauthorized",
              redirectTo: "/register",
            },
            { status: 401 },
          );
          response.headers.set("x-auth-entry", "/register");
          return clearSessionCookie(response);
        }

        return clearSessionCookie(
          NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
        );
      }

      return clearSessionCookie(
        NextResponse.redirect(new URL("/register", request.url)),
      );
    }
  }

  if (!isAuthenticated && hasHaSessionCookie) {
    // API handlers verify the portable cookie themselves; pages ask the
    // database (via /api/auth/me) before deciding this is a sign-out.
    if (pathname.startsWith("/api/") || (await isSessionLive(request))) {
      return NextResponse.next();
    }
  }

  if (!isAuthenticated) {
    if (pathname.startsWith("/api/")) {
      if (pathname === "/api/auth/me") {
        const hasUsers = await hasUsersInDb(request);
        const authEntry = getAuthEntryPath(hasUsers);
        const response = NextResponse.json(
          {
            error: "Unauthorized",
            redirectTo: authEntry,
          },
          { status: 401 },
        );
        response.headers.set("x-auth-entry", authEntry);
        return response;
      }

      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const hasUsers = await hasUsersInDb(request);
    const authUrl = new URL(getAuthEntryPath(hasUsers), request.url);
    authUrl.searchParams.set(
      "next",
      `${request.nextUrl.pathname}${request.nextUrl.search}`,
    );
    return NextResponse.redirect(authUrl);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
