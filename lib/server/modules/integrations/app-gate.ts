import "server-only";

import { request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import { connect } from "node:net";
import type { Duplex } from "node:stream";

import { CLIENT_IP_HEADER, isLocalClient } from "@/lib/server/modules/auth/client-ip";
import { recordSignIn } from "@/lib/server/modules/auth/devices";
import { clearLoginFailures, getLoginRateLimitKey, isLoginRateLimited, recordLoginFailure } from "@/lib/server/modules/auth/rate-limit";
import { AuthError, authenticateSession, loginUser, logoutSession } from "@/lib/server/modules/auth/service";
import { completeTotpLogin, TotpServiceError } from "@/lib/server/modules/auth/totp-service";
import { listInstalledStacksFromDb } from "@/lib/server/modules/apps/stacks-repository";
import { gatedRequests } from "@/lib/server/modules/integrations/app-gate-registry";
import { getCloudflareTunnelConfig } from "@/lib/server/modules/integrations/cloudflare-tunnel-config";
import type { InstalledStackConfig } from "@/lib/shared/contracts/apps";
import { renderGatePage } from "@/lib/server/modules/integrations/app-gate-page";
import { remoteGateHosts } from "@/lib/server/modules/remote-access/service";
import { vpnGateHosts } from "@/lib/server/modules/vpn/service";

/**
 * Apps published through the tunnel with a sign-in or a rate limit are routed
 * to Homeio instead of straight to the app. Homeio recognises them by Host,
 * checks the visitor, then passes the request on. Its own pages live under
 * /.homeio/ on the app's address, where no app keeps anything.
 */

export const GATE_COOKIE = "homeio_gate";
const GATE_PREFIX = "/.homeio/";
const CACHE_MS = 15_000;

type Gate = {
  appId: string;
  name: string;
  port: number;
  access: "anyone" | "signed-in";
  rateLimit: number | null;
  /** VPN names: anyone can type them in a Host header, so they never answer a visitor from the internet. */
  localOnly?: boolean;
};

/** Whether the tunnel has to send this app through Homeio. */
export function needsGate(stack: Pick<InstalledStackConfig, "publicAccess" | "publicRateLimit">) {
  return stack.publicAccess === "signed-in" || Boolean(stack.publicRateLimit);
}

/** Hosts another feature maps to installed apps (host → appId), all with one access rule. */
function addHostGates(gates: Map<string, Gate>, stacks: InstalledStackConfig[], hosts: Map<string, string>, rule: Pick<Gate, "access" | "localOnly">) {
  for (const [host, appId] of hosts) {
    const stack = stacks.find((s) => s.appId === appId);
    if (stack?.status !== "installed" || !stack.webUiPort) continue;
    gates.set(host, { appId, name: stack.displayName || stack.templateName || appId, port: stack.webUiPort, rateLimit: null, ...rule });
  }
}

let cache: { at: number; gates: Map<string, Gate> } = { at: 0, gates: new Map() };
let loading: Promise<Map<string, Gate>> | null = null;

export function clearAppGateCache() {
  cache = { at: 0, gates: cache.gates };
}

async function loadGates() {
  if (Date.now() - cache.at < CACHE_MS) return cache.gates;
  loading ??= (async () => {
    const gates = new Map<string, Gate>();
    try {
      const config = await getCloudflareTunnelConfig();
      const stacks = await listInstalledStacksFromDb();
      if (config.enabled && config.domain) {
        for (const stack of stacks) {
          if (stack.status !== "installed" || !stack.tunnelSubdomain || !stack.webUiPort || !needsGate(stack)) continue;
          gates.set(`${stack.tunnelSubdomain}.${config.domain}`.toLowerCase(), {
            appId: stack.appId,
            name: stack.displayName || stack.templateName || stack.appId,
            port: stack.webUiPort,
            access: stack.publicAccess === "signed-in" ? "signed-in" : "anyone",
            rateLimit: stack.publicRateLimit ?? null,
          });
        }
      }
      // VPN: <app>.home.arpa, reached only through the tunnel, which already checked the device.
      addHostGates(gates, stacks, await vpnGateHosts(), { access: "anyone", localOnly: true });
      // Remote access (beta): behind the sign-in, unless the owner opened that app to anyone.
      for (const access of ["signed-in", "anyone"] as const) addHostGates(gates, stacks, await remoteGateHosts(access), { access });
    } catch {
      // No database yet (first run): nothing is gated.
    }
    cache = { at: Date.now(), gates };
    return gates;
  })().finally(() => {
    loading = null;
  });
  return loading;
}

function hostOf(req: IncomingMessage) {
  return (req.headers.host ?? "").toLowerCase().replace(/:\d+$/, "");
}

/** The address server.ts resolved for this request; see client-ip.ts. */
function clientIp(req: IncomingMessage) {
  const ip = req.headers[CLIENT_IP_HEADER];
  return (typeof ip === "string" && ip) || "unknown";
}

function gateFor(req: IncomingMessage, gates: Map<string, Gate>) {
  const gate = gates.get(hostOf(req));
  return gate?.localOnly && !isLocalClient(clientIp(req)) ? undefined : gate;
}

// ponytail: in-memory fixed one-minute windows, per process; a restart resets them.
const hits = new Map<string, { window: number; count: number }>();
function overLimit(gate: Gate, ip: string, now = Date.now()) {
  if (!gate.rateLimit) return false;
  const window = Math.floor(now / 60_000);
  const key = `${gate.appId}\u0000${ip}`;
  const entry = hits.get(key);
  if (!entry || entry.window !== window) {
    if (hits.size > 20_000) hits.clear();
    hits.set(key, { window, count: 1 });
    return false;
  }
  entry.count += 1;
  return entry.count > gate.rateLimit;
}

function readCookie(header: string | undefined, name: string) {
  for (const part of (header ?? "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return decodeURIComponent(rest.join("="));
  }
  return null;
}

/** The app never sees Homeio's session. */
function withoutGateCookie(header: string | undefined) {
  if (!header) return undefined;
  const kept = header
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part && !part.startsWith(`${GATE_COOKIE}=`));
  return kept.length ? kept.join("; ") : undefined;
}

async function isSignedIn(req: IncomingMessage) {
  const session = await authenticateSession(readCookie(req.headers.cookie, GATE_COOKIE));
  return Boolean(session && !session.locked);
}

function isSecure(req: IncomingMessage) {
  return req.headers["x-forwarded-proto"] === "https";
}

/** A fetch-style Request for the auth helpers that read headers off one. */
function asRequest(req: IncomingMessage) {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value !== undefined) headers.set(key, Array.isArray(value) ? value.join(", ") : value);
  }
  return new Request(`http://${hostOf(req) || "localhost"}${req.url ?? "/"}`, { headers });
}

/** Only a path on this same address, never another site. */
function safeNext(value: string | null) {
  return value && value.startsWith("/") && !value.startsWith("//") && !value.startsWith("/\\") ? value : "/";
}

function send(res: ServerResponse, status: number, html: string, headers: Record<string, string | string[]> = {}) {
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Frame-Options": "DENY",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
    ...headers,
  });
  res.end(html);
}

function redirect(res: ServerResponse, location: string, headers: Record<string, string | string[]> = {}) {
  res.writeHead(303, { Location: location, "Cache-Control": "no-store", ...headers });
  res.end();
}

function sessionCookie(req: IncomingMessage, token: string, expiresAt: Date) {
  return `${GATE_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Expires=${expiresAt.toUTCString()}${isSecure(req) ? "; Secure" : ""}`;
}

async function readForm(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 16_384) throw new Error("Form too large");
    chunks.push(chunk as Buffer);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

async function handleGatePage(req: IncomingMessage, res: ServerResponse, gate: Gate, url: URL) {
  if (url.pathname === `${GATE_PREFIX}sign-out`) {
    await logoutSession(readCookie(req.headers.cookie, GATE_COOKIE));
    redirect(res, `${GATE_PREFIX}sign-in`, { "Set-Cookie": `${GATE_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Expires=${new Date(0).toUTCString()}` });
    return;
  }
  if (url.pathname !== `${GATE_PREFIX}sign-in`) {
    send(res, 404, renderGatePage({ app: gate.name, step: "missing" }));
    return;
  }
  const next = safeNext(url.searchParams.get("next"));
  if (req.method !== "POST") {
    send(res, 200, renderGatePage({ app: gate.name, step: "password", next }));
    return;
  }

  const form = await readForm(req).catch(() => new URLSearchParams());
  const formNext = safeNext(form.get("next"));
  const request = asRequest(req);
  const partial = form.get("partial");

  if (partial) {
    try {
      const result = await completeTotpLogin({ partialAuthToken: partial, code: (form.get("code") ?? "").replace(/\s/g, "") });
      void recordSignIn(request, result.user.username, "success").catch(() => undefined);
      redirect(res, formNext, { "Set-Cookie": sessionCookie(req, result.sessionToken, result.sessionExpiresAt) });
    } catch (error) {
      const message =
        error instanceof TotpServiceError && error.code === "partial_auth_expired"
          ? "That took too long. Sign in again."
          : error instanceof TotpServiceError && error.statusCode === 429
            ? "Too many wrong codes. Wait a few minutes, then sign in again."
            : "That code didn’t work.";
      const restart = error instanceof TotpServiceError && (error.code === "partial_auth_expired" || error.statusCode === 429);
      send(res, 401, renderGatePage({ app: gate.name, step: restart ? "password" : "code", next: formNext, partial, error: message }));
    }
    return;
  }

  const username = (form.get("username") ?? "").trim();
  const password = form.get("password") ?? "";
  const key = getLoginRateLimitKey(request, username);
  if (isLoginRateLimited(key)) {
    void recordSignIn(request, username, "blocked").catch(() => undefined);
    send(res, 429, renderGatePage({ app: gate.name, step: "password", next: formNext, username, error: "Too many attempts. Try again in a few minutes." }));
    return;
  }
  try {
    const result = await loginUser({ username, password });
    clearLoginFailures(key);
    if (result.kind === "partial") {
      send(res, 200, renderGatePage({ app: gate.name, step: "code", next: formNext, partial: result.partialAuthToken }));
      return;
    }
    void recordSignIn(request, result.user.username, "success").catch(() => undefined);
    redirect(res, formNext, { "Set-Cookie": sessionCookie(req, result.token, result.expiresAt) });
  } catch (error) {
    if (error instanceof AuthError && error.statusCode === 401) {
      recordLoginFailure(key);
      void recordSignIn(request, username, "failed").catch(() => undefined);
    }
    send(res, 401, renderGatePage({ app: gate.name, step: "password", next: formNext, username, error: "Wrong name or password." }));
  }
}

function forwardedHeaders(req: IncomingMessage): IncomingHttpHeaders {
  const headers: IncomingHttpHeaders = { ...req.headers };
  const cookie = withoutGateCookie(req.headers.cookie);
  if (cookie) headers.cookie = cookie;
  else delete headers.cookie;
  const ip = clientIp(req);
  // The resolved address only: whatever the visitor put in these headers is dropped.
  headers["x-forwarded-for"] = ip;
  headers["x-real-ip"] = ip;
  headers["x-forwarded-host"] = req.headers.host;
  headers["x-forwarded-proto"] = req.headers["x-forwarded-proto"] ?? "http";
  return headers;
}

function proxyHttp(req: IncomingMessage, res: ServerResponse, gate: Gate, target: string) {
  const upstream = httpRequest(
    { host: target, port: gate.port, method: req.method, path: req.url, headers: forwardedHeaders(req) },
    (response) => {
      res.writeHead(response.statusCode ?? 502, response.statusMessage, response.headers);
      response.pipe(res);
    },
  );
  upstream.on("error", () => {
    if (res.headersSent) res.destroy();
    else send(res, 502, renderGatePage({ app: gate.name, step: "down" }));
  });
  req.pipe(upstream);
}

/**
 * Handles the request when its Host is a gated app; false lets Homeio serve it.
 * `target` is where the app answers, the same address the tunnel used before.
 */
export async function handleAppGateRequest(req: IncomingMessage, res: ServerResponse, target: string) {
  const gate = gateFor(req, await loadGates());
  if (!gate) return false;

  if (overLimit(gate, clientIp(req))) {
    send(res, 429, renderGatePage({ app: gate.name, step: "slow" }), { "Retry-After": "60" });
    return true;
  }
  const url = new URL(req.url ?? "/", "http://gate");
  if (url.pathname.startsWith(GATE_PREFIX)) {
    await handleGatePage(req, res, gate, url);
    return true;
  }
  if (gate.access === "signed-in" && !(await isSignedIn(req))) {
    const wantsPage = (req.method === "GET" || req.method === "HEAD") && (req.headers.accept ?? "").includes("text/html");
    if (wantsPage) redirect(res, `${GATE_PREFIX}sign-in?next=${encodeURIComponent(`${url.pathname}${url.search}`)}`);
    else send(res, 401, renderGatePage({ app: gate.name, step: "password", next: "/" }));
    return true;
  }
  proxyHttp(req, res, gate, target);
  return true;
}

export function rawRequestHead(req: IncomingMessage) {
  const lines = [`${req.method} ${req.url} HTTP/1.1`];
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    const name = req.rawHeaders[i]!;
    let value = req.rawHeaders[i + 1]!;
    const lower = name.toLowerCase();
    if (lower === "x-forwarded-for" || lower === "x-real-ip") continue;
    if (lower === "cookie") {
      const kept = withoutGateCookie(value);
      if (!kept) continue;
      value = kept;
    }
    lines.push(`${name}: ${value}`);
  }
  const ip = clientIp(req);
  lines.push(`X-Forwarded-For: ${ip}`, `X-Real-IP: ${ip}`);
  return `${lines.join("\r\n")}\r\n\r\n`;
}

/**
 * The websocket side, for apps that live-update. Synchronous on purpose up to
 * the moment it claims the request, so the terminal's own upgrade handler can
 * see the claim and stay away from it.
 */
export function handleAppGateUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, target: string) {
  const loaded = loadGates();
  const claimed = gateFor(req, cache.gates);
  if (!claimed) return;
  gatedRequests.add(req);

  const refuse = (status: string) => {
    socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  };
  if (overLimit(claimed, clientIp(req))) return refuse("429 Too Many Requests");

  void (async () => {
    // The rule as it is now: it may have just changed.
    const gate = gateFor(req, await loaded);
    if (!gate) return refuse("404 Not Found");
    if (gate.access === "signed-in" && !(await isSignedIn(req))) return refuse("401 Unauthorized");
    const upstream = connect(gate.port, target, () => {
      upstream.write(rawRequestHead(req));
      if (head.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    const close = () => {
      upstream.destroy();
      socket.destroy();
    };
    upstream.on("error", close);
    socket.on("error", close);
  })();
}
