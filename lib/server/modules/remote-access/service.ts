import "server-only";

import { dockerCall, type DockerResponse } from "@/lib/server/modules/docker/engine";
import { logServerAction } from "@/lib/server/logging/logger";
import { listInstalledStacksFromDb } from "@/lib/server/modules/apps/stacks-repository";
import { clearAppGateCache } from "@/lib/server/modules/integrations/app-gate";
import { HOMEIO_COMPONENT_LABEL } from "@/lib/server/modules/integrations/cloudflared-connectors";
import { resolveHomeioOriginPort, resolveOriginHost } from "@/lib/server/modules/integrations/cloudflare-tunnel-exposure";
import { REMOTE_ACCESS_ZONE, toSubdomain } from "@/lib/shared/app-address";
import { isContainerRuntime } from "@/lib/server/modules/system/update-service";
import { openSecret, readSetting, sealSecret, writeSetting } from "@/lib/server/modules/system/settings-store";
import { REMOTE_ACCESS_PRICE_FALLBACK, type RemoteAccessAccount, type RemoteAccessApp, type RemoteAccessNameCheck, type RemoteAccessStatus } from "@/lib/shared/contracts/remote-access";

/**
 * Remote access (beta): <name>.homeio.me through the Homeio relay.
 *
 * The relay (frps on a VPS) routes by SNI and never decrypts. Two containers
 * run here, next to Homeio like cloudflared: frpc dials out to the relay, and
 * Caddy holds the Let's Encrypt certificate (HTTP-01 through the tunnel),
 * reads the visitor's real address from the PROXY header frpc adds, and hands
 * every request to Homeio. Apps are reached as <app>.<name>.homeio.me through
 * the app gate, which asks for the Homeio sign-in first unless the owner opened
 * that app to anyone (phone apps can't pass our sign-in page).
 *
 * Claiming a name needs a homeio.me account (30-day trial, then Premium). The
 * server signs in with a code sent by email and keeps the account token sealed;
 * turning remote access off keeps it.
 */

export const RELAY_API = process.env.HOMEIO_RELAY_API ?? "https://api.homeio.me";
const ZONE = REMOTE_ACCESS_ZONE;
const COMPONENT = "remote-access";
const FRPC = { name: "homeio-remote-frpc", image: "ghcr.io/fatedier/frpc:v0.72.0" };
const CADDY = { name: "homeio-remote-caddy", image: "caddy:2.11.2-alpine", volume: "homeio-remote-caddy" };
// Loopback only, on ports no app is likely to hold.
const HTTP_PORT = 12480;
const HTTPS_PORT = 12443;
const NAME = /^[a-z0-9][a-z0-9-]{1,18}[a-z0-9]$/;

type Stored = {
  name?: string;
  apps?: string[];
  /** Of those, the ones opened without the Homeio sign-in. */
  open?: string[];
  /** Key of the last plan notice sent (notices.ts). */
  notice?: string;
  /** The address the relay took back; `apps` stays, for the next address. */
  released?: { name: string; at: number };
};
type Relay = { addr: string; port: number; token: string };

export class RemoteAccessError extends Error {
  constructor(message: string, readonly status = 400, readonly code = "remote_access_error") {
    super(message);
  }
}

export async function readRemoteAccess(): Promise<{ name: string | null; apps: string[]; open: string[]; notice?: string; released?: Stored["released"] }> {
  const stored = ((await readSetting("remoteAccessJson")) ?? {}) as Stored;
  return { ...stored, name: stored.name ?? null, apps: stored.apps ?? [], open: stored.open ?? [] };
}

const domainOf = (name: string) => `${name}.${ZONE}`;
const appHost = (appId: string, name: string) => `${toSubdomain(appId)}.${domainOf(name)}`;

export async function relayCall(path: string, init: RequestInit = {}, token?: string) {
  const response = await fetch(`${RELAY_API}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    signal: AbortSignal.timeout(15_000),
  }).catch(() => {
    throw new RemoteAccessError("The relay does not answer. Try again in a moment.", 502, "relay_unreachable");
  });
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: response.status, body };
}

export async function checkName(name: string): Promise<RemoteAccessNameCheck> {
  const { status, body } = await relayCall(`/relay/name/${encodeURIComponent(name)}`);
  if (status !== 200) throw new RemoteAccessError("The relay could not check that name.", 502);
  return body as RemoteAccessNameCheck;
}

/** The first free name among user, user-home, user2…user5, to pre-fill the setup step; null when none is free. */
export async function suggestName(username: string) {
  const base = username.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 15).replace(/-+$/, "");
  if (!base) return null;
  for (const name of [base, `${base}-home`, `${base}2`, `${base}3`, `${base}4`, `${base}5`]) {
    if ((await checkName(name).catch(() => null))?.available) return name;
  }
  return null;
}

// --- homeio.me account ------------------------------------------------------

let accountCache: { at: number; account: RemoteAccessAccount | null } = { at: 0, account: null };

export const accountToken = async () => openSecret(await readSetting("remoteAccessAccountSecret"));

/** The relay answers in lower case ("wrong or expired code"); the dialogs show sentences. */
const sentence = (text: string) => {
  const t = text.charAt(0).toUpperCase() + text.slice(1);
  return /[.!?]$/.test(t) ? t : `${t}.`;
};

function relayError(status: number, body: Record<string, unknown>, fallback: string) {
  return new RemoteAccessError(sentence(String(body.error ?? fallback)), status === 429 ? 429 : status >= 500 ? 502 : 400);
}

/** Emails a 6-digit code to sign this server in to homeio.me. */
export async function startAccountSignIn(email: string) {
  const { status, body } = await relayCall("/relay/auth/start", { method: "POST", body: JSON.stringify({ email }) });
  if (status !== 200) throw relayError(status, body, "The code could not be sent.");
}

export async function verifyAccountSignIn(email: string, code: string): Promise<RemoteAccessAccount> {
  const { status, body } = await relayCall("/relay/auth/verify", { method: "POST", body: JSON.stringify({ email, code }) });
  if (status !== 200) throw relayError(status, body, "Wrong or expired code.");
  await writeSetting("remoteAccessAccountSecret", sealSecret(String(body.token)));
  const account = body.account as RemoteAccessAccount;
  accountCache = { at: Date.now(), account };
  return account;
}

/** The signed-in account, read from the relay at most once a minute; null when signed out or the relay forgot the token. */
export async function readAccount(fresh = false): Promise<RemoteAccessAccount | null> {
  const token = await accountToken();
  if (!token) return null;
  if (!fresh && Date.now() - accountCache.at < 60_000) return accountCache.account;
  const { status, body } = await relayCall("/relay/account", {}, token).catch(() => ({ status: 0, body: {} }));
  if (status === 401) {
    await writeSetting("remoteAccessAccountSecret", null);
    accountCache = { at: Date.now(), account: null };
  } else if (status === 200) {
    accountCache = { at: Date.now(), account: body as unknown as RemoteAccessAccount };
  }
  return accountCache.account;
}

export async function signOutAccount() {
  await writeSetting("remoteAccessAccountSecret", null);
  accountCache = { at: Date.now(), account: null };
}

// --- containers ------------------------------------------------------------

const failed = (response: DockerResponse) => response.statusCode >= 400;
const toError = (action: string, response: DockerResponse) =>
  new Error(`${action} failed (${response.statusCode}): ${response.body.slice(0, 300)}`);

export function frpcConfig(name: string, token: string, relay: Relay) {
  const domains = `["${domainOf(name)}", "*.${domainOf(name)}"]`;
  return `serverAddr = "${relay.addr}"
serverPort = ${relay.port}
auth.token = "${relay.token}"
user = "${name}"
metadatas.token = "${token}"
log.level = "warn"

[[proxies]]
name = "https"
type = "https"
customDomains = ${domains}
localIP = "127.0.0.1"
localPort = ${HTTPS_PORT}
transport.proxyProtocolVersion = "v2"

[[proxies]]
name = "http"
type = "http"
customDomains = ${domains}
localIP = "127.0.0.1"
localPort = ${HTTP_PORT}
`;
}

export function caddyConfig(origin: string) {
  return `{
	http_port ${HTTP_PORT}
	https_port ${HTTPS_PORT}
	default_bind 127.0.0.1
	on_demand_tls {
		ask ${origin}/api/public/remote-access/ask
	}
	servers 127.0.0.1:${HTTPS_PORT} {
		listener_wrappers {
			proxy_protocol {
				allow 127.0.0.1/32
			}
			tls
		}
	}
}

https:// {
	tls {
		on_demand
	}
	reverse_proxy ${origin}
}

http:// {
	redir https://{host}{uri} permanent
}
`;
}

async function removeContainer(name: string) {
  const response = await dockerCall(`/containers/${name}?force=true`, { method: "DELETE", timeoutMs: 30_000 });
  if (response.statusCode !== 404 && failed(response)) throw toError(`Removing ${name}`, response);
}

/** The config goes in through the environment, so nothing is mounted from a host path (Docker installs see other paths). */
async function runContainer(spec: { name: string; image: string }, conf: string, command: string, binds: string[] = []) {
  const pulled = await dockerCall(`/images/create?fromImage=${encodeURIComponent(spec.image)}`, { method: "POST", timeoutMs: 300_000 });
  if (failed(pulled)) throw toError(`Pulling ${spec.image}`, pulled);
  await removeContainer(spec.name);
  const created = await dockerCall(`/containers/create?name=${spec.name}`, {
    method: "POST",
    body: {
      Image: spec.image,
      Entrypoint: ["sh", "-c"],
      Cmd: [`printf '%s' "$HOMEIO_CONF" > /tmp/homeio.conf && exec ${command} /tmp/homeio.conf`],
      Env: [`HOMEIO_CONF=${conf}`],
      Labels: { [HOMEIO_COMPONENT_LABEL]: COMPONENT },
      HostConfig: { NetworkMode: "host", RestartPolicy: { Name: "unless-stopped" }, Binds: binds },
    },
    timeoutMs: 60_000,
  });
  if (failed(created)) throw toError(`Creating ${spec.name}`, created);
  const started = await dockerCall(`/containers/${spec.name}/start`, { method: "POST", timeoutMs: 60_000 });
  if (failed(started)) throw toError(`Starting ${spec.name}`, started);
}

async function isRunning(name: string) {
  const response = await dockerCall(`/containers/${name}/json`, { timeoutMs: 10_000 }).catch(() => null);
  if (!response || failed(response)) return false;
  return Boolean((JSON.parse(response.body) as { State?: { Running?: boolean } }).State?.Running);
}

/**
 * Where Caddy, on the host's network, reaches Homeio. A script install: nginx on
 * loopback, which nginx trusts for X-Forwarded-Proto. Docker: this container's
 * own address and the port Homeio listens on inside it (the published 12026
 * only exists on the host's addresses).
 */
export function homeioOrigin() {
  const port = Number(process.env.HOMEIO_TUNNEL_HOMEIO_PORT) || (isContainerRuntime() ? Number(process.env.PORT) || 3000 : resolveHomeioOriginPort());
  return `http://${isContainerRuntime() ? resolveOriginHost() : "127.0.0.1"}:${port}`;
}

async function startContainers(name: string, token: string) {
  const { status, body } = await relayCall("/relay/me", {}, token);
  if (status === 401) throw new RemoteAccessError("The relay no longer knows this address. Turn remote access off and on again.", 409, "relay_forgot");
  if (status !== 200) throw new RemoteAccessError("The relay could not be reached. Try again in a moment.", 502);
  const origin = homeioOrigin();
  await runContainer(CADDY, caddyConfig(origin), "caddy run --adapter caddyfile --config", [`${CADDY.volume}:/data`]);
  await runContainer(FRPC, frpcConfig(name, token, body.relay as Relay), "frpc -c");
}

// --- state -----------------------------------------------------------------

let health: { at: number; ok: boolean } = { at: 0, ok: false };

/** Opens the address from here, round the relay; the first call also has Caddy fetch the certificate. */
async function answersFromOutside(domain: string) {
  if (Date.now() - health.at < 20_000) return health.ok;
  const ok = await fetch(`https://${domain}/api/health`, { signal: AbortSignal.timeout(10_000) })
    .then((r) => r.ok, () => false);
  health = { at: Date.now(), ok };
  return ok;
}

let priceCache = { at: 0, ok: false, price: REMOTE_ACCESS_PRICE_FALLBACK };

/** The Premium price as the relay reads it from Stripe: an hour once known, a minute after a failure. */
async function readPrice(): Promise<string> {
  if (Date.now() - priceCache.at < (priceCache.ok ? 3_600_000 : 60_000)) return priceCache.price;
  const { status, body } = await relayCall("/relay/prices").catch(() => ({ status: 0, body: {} as Record<string, unknown> }));
  const p = body as { currency?: string; monthly?: { amount?: number }; yearly?: { amount?: number }; founder?: { amount?: number } | null };
  const ok = status === 200 && typeof p.currency === "string" && typeof p.monthly?.amount === "number" && typeof p.yearly?.amount === "number";
  const money = (n: number) => `${n % 1 ? n.toFixed(2) : n} ${p.currency === "eur" ? "€" : p.currency!.toUpperCase()}`;
  priceCache = {
    at: Date.now(),
    ok,
    price: ok
      ? typeof p.founder?.amount === "number"
        ? `${money(p.founder.amount)} a month for life`
        : `${money(p.monthly!.amount!)} a month or ${money(p.yearly!.amount!)} a year`
      : priceCache.ok ? priceCache.price : REMOTE_ACCESS_PRICE_FALLBACK,
  };
  return priceCache.price;
}

let releaseCheckedAt = 0;

/**
 * The relay takes a name back 30 days after the plan ends, and somebody else may
 * hold it by now. Only its "unknown token" for this server's own token counts.
 */
async function dropReleasedName(account: RemoteAccessAccount | null, connected: boolean) {
  const { name, apps } = await readRemoteAccess();
  const sealed = await readSetting("remoteAccessTokenSecret");
  const token = openSecret(sealed);
  if (!name || !token) return false;
  const suspect = account?.names ? !account.names.some((n) => n.name === name) : !connected;
  if (!suspect || Date.now() - releaseCheckedAt < 60_000) return false;
  releaseCheckedAt = Date.now();
  const { status } = await relayCall("/relay/me", {}, token).catch(() => ({ status: 0 }));
  // Turned off, or on again, while the relay was answering.
  if (status !== 401 || (await readSetting("remoteAccessTokenSecret")) !== sealed) return false;
  const at = account && account.nameKeptUntil < Date.now() ? account.nameKeptUntil : Date.now();
  await writeSetting("remoteAccessJson", { apps, released: { name, at } });
  await writeSetting("remoteAccessTokenSecret", null);
  clearAppGateCache();
  await Promise.all([FRPC.name, CADDY.name].map((container) => removeContainer(container).catch(() => undefined)));
  logServerAction({ level: "info", layer: "service", action: "remote-access.released", status: "success", message: `The relay released ${domainOf(name)}` });
  return true;
}

/** For the hourly check: the account as it is now, and the address if it is still ours. */
export async function refreshRemoteAccess() {
  if (!(await readRemoteAccess()).name) return { account: null, domain: null };
  const account = await readAccount(true);
  await dropReleasedName(account, false);
  const { name } = await readRemoteAccess();
  return { account, domain: name ? domainOf(name) : null };
}

export async function markNoticeSent(notice: string) {
  const stored = await readRemoteAccess();
  if (stored.name) await writeSetting("remoteAccessJson", { ...stored, notice });
}

export async function getRemoteAccessStatus(): Promise<RemoteAccessStatus> {
  const { name, apps, open, released } = await readRemoteAccess();
  if (name && Date.now() - reportedAt > 3_600_000) void reportToRelay(); // picks up a new version after an update
  const stacks = (await listInstalledStacksFromDb().catch(() => [])).filter((s) => s.status === "installed" && s.webUiPort);
  const appList = name
    ? stacks.map((s) => ({
        appId: s.appId,
        name: s.displayName || s.templateName || s.appId,
        iconUrl: s.iconUrl,
        host: appHost(s.appId, name),
        enabled: apps.includes(s.appId),
        access: open.includes(s.appId) ? ("anyone" as const) : ("signed-in" as const),
      }))
    : [];
  const [account, price] = await Promise.all([readAccount(), readPrice()]);
  if (!name) {
    const appNames = stacks.filter((s) => apps.includes(s.appId)).map((s) => s.displayName || s.templateName || s.appId);
    return {
      enabled: false, name: null, domain: null, connected: false, error: null, apps: [], account, price,
      released: released ? { ...released, domain: domainOf(released.name), apps: appNames } : null,
    };
  }

  const domain = domainOf(name);
  const [frpc, caddy] = await Promise.all([isRunning(FRPC.name), isRunning(CADDY.name)]);
  const connected = frpc && caddy && (await answersFromOutside(domain));
  if (await dropReleasedName(account, connected)) return getRemoteAccessStatus();
  const error = connected
    ? null
    : account?.status === "expired"
      ? `Your ${account.plan ? "Premium plan" : "free trial"} has ended.`
      : !frpc || !caddy
        ? "The tunnel is stopped on this server."
        : "The relay does not answer.";
  return { enabled: true, name, domain, connected, error, apps: appList, account, released: null, price };
}

let reportedAt = 0;

/** Tells the relay this version and the apps open from outside, shown on homeio.me/account. Best effort. */
async function reportToRelay() {
  reportedAt = Date.now();
  const { name, apps } = await readRemoteAccess();
  const token = openSecret(await readSetting("remoteAccessTokenSecret"));
  if (!name || !token) return;
  const stacks = await listInstalledStacksFromDb().catch(() => []);
  const appNames = apps.map((id) => {
    const stack = stacks.find((s) => s.appId === id);
    return stack?.displayName || stack?.templateName || id;
  });
  const body = JSON.stringify({ version: process.env.NEXT_PUBLIC_APP_VERSION, apps: appNames });
  await relayCall("/relay/me", { method: "POST", body }, token).catch(() => null);
}

export async function enableRemoteAccess(name: string): Promise<RemoteAccessStatus> {
  const before = await readRemoteAccess();
  if (before.name) throw new RemoteAccessError("Remote access is already on.", 409);
  if (!NAME.test(name) || name.includes("--")) throw new RemoteAccessError("3 to 20 lowercase letters, digits or single dashes.");
  const accountTok = await accountToken();
  if (!accountTok) throw new RemoteAccessError("Sign in to homeio.me first.", 401, "signin_required");
  const { status, body } = await relayCall("/relay/register", { method: "POST", body: JSON.stringify({ name }) }, accountTok);
  if (status === 401) {
    await signOutAccount();
    throw new RemoteAccessError("Sign in to homeio.me again.", 401, "signin_required");
  }
  if (status === 402) throw new RemoteAccessError("Your free trial has ended. Choose a plan on homeio.me.", 402, "trial_ended");
  if (status === 403 && body.error === "beta full") throw new RemoteAccessError("Remote access is full for now.", 403, "beta_full");
  if (status === 409 && body.name) throw new RemoteAccessError(`This account already has ${String(body.name)}.${ZONE}.`, 409, "account_has_name");
  if (status !== 201) throw new RemoteAccessError(sentence(String(body.error ?? "The relay refused that name.")), status === 409 ? 409 : 400);

  const token = String(body.token);
  await writeSetting("remoteAccessTokenSecret", sealSecret(token));
  // After a released address, the apps that were open from outside open again at the new one.
  await writeSetting("remoteAccessJson", { name, apps: before.released ? before.apps : [] });
  clearAppGateCache();
  health = { at: 0, ok: false };
  await startContainers(name, token);
  void reportToRelay();
  logServerAction({ level: "info", layer: "service", action: "remote-access.enable", status: "success", message: `Remote access on as ${domainOf(name)}` });
  return getRemoteAccessStatus();
}

/** "Try now": recreate both containers with the stored token. */
export async function restartRemoteAccess(): Promise<RemoteAccessStatus> {
  const { name } = await readRemoteAccess();
  const token = openSecret(await readSetting("remoteAccessTokenSecret"));
  if (!name || !token) throw new RemoteAccessError("Remote access is off.", 409);
  health = { at: 0, ok: false };
  await startContainers(name, token);
  return getRemoteAccessStatus();
}

export async function setRemoteAccessApps(appIds: string[]): Promise<RemoteAccessStatus> {
  const stored = await readRemoteAccess();
  if (!stored.name) throw new RemoteAccessError("Remote access is off.", 409);
  const apps = [...new Set(appIds.filter((id) => typeof id === "string"))];
  // An app that is closed goes back behind the sign-in, for the next time it opens.
  await writeSetting("remoteAccessJson", { ...stored, apps, open: stored.open.filter((id) => apps.includes(id)) });
  clearAppGateCache();
  void reportToRelay();
  return getRemoteAccessStatus();
}

/** Who may open an app from outside: people signed in to Homeio, or anyone with the address. */
export async function setRemoteAppAccess(appId: string, access: RemoteAccessApp["access"]): Promise<RemoteAccessStatus> {
  const stored = await readRemoteAccess();
  if (!stored.name) throw new RemoteAccessError("Remote access is off.", 409);
  if (!stored.apps.includes(appId)) throw new RemoteAccessError("Open this app from outside first.", 409);
  const open = stored.open.filter((id) => id !== appId);
  await writeSetting("remoteAccessJson", { ...stored, open: access === "anyone" ? [...open, appId] : open });
  clearAppGateCache();
  logServerAction({ level: "info", layer: "service", action: "remote-access.app-access", status: "success", message: `${appId} opens from outside for ${access === "anyone" ? "anyone" : "signed-in people"}` });
  return getRemoteAccessStatus();
}

/** On uninstall: installed again, an app has no account yet, so it must not come back open to anyone. */
export async function forgetRemoteAppAccess(appId: string) {
  const stored = await readRemoteAccess();
  if (!stored.open.includes(appId)) return;
  await writeSetting("remoteAccessJson", { ...stored, open: stored.open.filter((id) => id !== appId) });
  clearAppGateCache();
}

export async function disableRemoteAccess(): Promise<RemoteAccessStatus> {
  const token = openSecret(await readSetting("remoteAccessTokenSecret"));
  await removeContainer(FRPC.name);
  await removeContainer(CADDY.name);
  await dockerCall(`/volumes/${CADDY.volume}`, { method: "DELETE", timeoutMs: 30_000 }).catch(() => null);
  // Frees the name on the relay; a relay that does not answer keeps it until it is cleaned up there.
  if (token) await relayCall("/relay/me", { method: "DELETE" }, token).catch(() => null);
  await writeSetting("remoteAccessTokenSecret", null);
  await writeSetting("remoteAccessJson", {});
  clearAppGateCache();
  logServerAction({ level: "info", layer: "service", action: "remote-access.disable", status: "success", message: "Remote access off" });
  return getRemoteAccessStatus();
}

/** Caddy's on-demand TLS asks here before it fetches a certificate: only our own name and the apps opened from outside. */
export async function isRemoteHost(host: string) {
  const { name, apps } = await readRemoteAccess();
  if (!name) return false;
  const h = host.toLowerCase();
  return h === domainOf(name) || apps.some((appId) => appHost(appId, name) === h);
}

/** The app gate's remote entries with this access rule: <app>.<name>.homeio.me → app. */
export async function remoteGateHosts(access: RemoteAccessApp["access"]): Promise<Map<string, string>> {
  const { name, apps, open } = await readRemoteAccess();
  if (!name) return new Map();
  return new Map(apps.filter((appId) => open.includes(appId) === (access === "anyone")).map((appId) => [appHost(appId, name), appId]));
}
