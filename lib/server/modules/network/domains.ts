import "server-only";

import acme from "acme-client";
import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { logServerAction } from "@/lib/server/logging/logger";
import { deleteDnsRecords, deleteTunnelRoute, createTunnelRoute, decodeConnectorToken, findZone, upsertDnsRecord } from "@/lib/server/modules/integrations/cloudflare-api";
import { getCloudflareTunnelConfig } from "@/lib/server/modules/integrations/cloudflare-tunnel-config";
import { resolveHomeioOriginPort, resolveOriginHost } from "@/lib/server/modules/integrations/cloudflare-tunnel-exposure";
import { getNetworkOverview } from "@/lib/server/modules/network/overview-service";
import { isContainerRuntime } from "@/lib/server/modules/system/update-service";
import { readSetting, writeSetting } from "@/lib/server/modules/system/settings-store";
import * as nginx from "@/lib/server/platform/nginx";
import type { DomainsState, DomainTarget, HomeioDomain } from "@/lib/shared/contracts/network";

/**
 * "Add a domain" (board CSet21_domain).
 *
 * This network: an A record on Cloudflare (the API token saved for the tunnel)
 * points the name at this server's LAN address, Let's Encrypt checks ownership
 * through a TXT record (so no port is opened), and an nginx site on 443 hands
 * the traffic to the existing site on 80. Renewed when 30 days are left.
 *
 * The internet: a public hostname on the Cloudflare Tunnel, Cloudflare's certificate.
 */

const CERT_ROOT = process.env.HOMEIO_CERT_ROOT ?? "/etc/homeio/certs";
const NGINX_SITES = process.env.HOMEIO_NGINX_SITES ?? "/etc/nginx/sites-enabled";
const HOSTNAME = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const RENEW_BEFORE_MS = 30 * 24 * 3600 * 1000;
const MAX_DOMAINS = 10;

export class DomainError extends Error {}

async function exists(file: string) {
  return access(file, constants.F_OK).then(() => true, () => false);
}

async function readDomains(): Promise<HomeioDomain[]> {
  const raw = await readSetting("domainsJson");
  return Array.isArray(raw) ? (raw as HomeioDomain[]) : [];
}

async function saveDomain(next: HomeioDomain | { domain: string; remove: true }) {
  const all = (await readDomains()).filter((d) => d.domain !== next.domain);
  await writeSetting("domainsJson", "remove" in next ? all : [...all, next]);
}

export async function readDomainsState(): Promise<DomainsState> {
  const cf = await getCloudflareTunnelConfig().catch(() => null);
  const cloudflare = Boolean(cf?.apiToken);
  const lanAvailable = isContainerRuntime()
    ? "Only on a server install, not in Docker"
    : !(await exists(NGINX_SITES))
      ? "nginx is not set up on this server"
      : null;
  const internetAvailable = cf?.enabled && cf.token && decodeConnectorToken(cf.token) ? null : "Set up the Cloudflare Tunnel first";
  return { domains: await readDomains(), lanAvailable, internetAvailable, cloudflare };
}

export function nginxSite(domain: string) {
  const dir = path.join(/* turbopackIgnore: true */ CERT_ROOT, domain);
  return `# Written by Homeio (Settings › Network › Domains). Removed with the domain.
server {
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name ${domain};
    ssl_certificate ${dir}/fullchain.pem;
    ssl_certificate_key ${dir}/key.pem;
    client_max_body_size 0;

    location / {
        # The site on port 80 already knows every Homeio path, websockets included.
        proxy_pass http://127.0.0.1:80;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $http_connection;
        proxy_request_buffering off;
        proxy_buffering off;
        proxy_read_timeout 1h;
    }
}
`;
}

const sitePath = (domain: string) => path.join(NGINX_SITES, `homeio-domain-${domain}.conf`);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function lanAddress() {
  const overview = await getNetworkOverview();
  const main = overview.interfaces.find((i) => i.isDefault && i.ip4) ?? overview.interfaces.find((i) => i.up && i.ip4);
  if (!main?.ip4) throw new DomainError("This server has no address on the network");
  return main.ip4.split("/")[0]!;
}

/** Let's Encrypt through a DNS check on Cloudflare; writes the key and chain beside each other. */
async function issueCertificate(domain: string, apiToken: string, zoneId: string) {
  const dir = path.join(/* turbopackIgnore: true */ CERT_ROOT, domain);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const accountPath = path.join(CERT_ROOT, "account.key");
  const accountKey = (await readFile(accountPath).catch(() => null)) ?? (await acme.crypto.createPrivateRsaKey());
  await writeFile(accountPath, accountKey, { mode: 0o600 });
  const client = new acme.Client({ directoryUrl: process.env.HOMEIO_ACME_DIRECTORY ?? acme.directory.letsencrypt.production, accountKey });
  const [key, csr] = await acme.crypto.createCsr({ commonName: domain });
  const record = `_acme-challenge.${domain}`;
  const cert = await client.auto({
    csr,
    termsOfServiceAgreed: true,
    challengePriority: ["dns-01"],
    // Our own resolver may cache the old answer; Cloudflare is quick, so wait instead of looking.
    skipChallengeVerification: true,
    challengeCreateFn: async (_authz, _challenge, keyAuthorization) => {
      await upsertDnsRecord(apiToken, zoneId, { type: "TXT", name: record, content: keyAuthorization, ttl: 60 });
      await sleep(15_000);
    },
    challengeRemoveFn: async (_authz, _challenge, keyAuthorization) => {
      await deleteDnsRecords(apiToken, zoneId, record, "TXT", keyAuthorization).catch(() => undefined);
    },
  });
  await writeFile(path.join(dir, "key.pem"), key, { mode: 0o600 });
  await writeFile(path.join(dir, "fullchain.pem"), cert, { mode: 0o644 });
  return acme.crypto.readCertificateInfo(cert).notAfter.toISOString();
}

async function run(domain: string, target: DomainTarget) {
  const step = async (text: string) => saveDomain({ domain, target, status: "working", step: text, expiresAt: null, error: null });
  try {
    const cf = await getCloudflareTunnelConfig();
    if (!cf.apiToken) throw new DomainError("Add a Cloudflare API token in Integrations › Cloudflare Tunnel first");
    await step("Looking for the domain on Cloudflare");
    const zone = await findZone(cf.apiToken, domain);

    if (target === "internet") {
      const ids = cf.token ? decodeConnectorToken(cf.token) : null;
      if (!ids) throw new DomainError("Set up the Cloudflare Tunnel first");
      await step("Publishing it through the tunnel");
      await createTunnelRoute({ apiToken: cf.apiToken, ...ids, domain: zone.name, hostname: domain, service: `http://${resolveOriginHost()}:${resolveHomeioOriginPort()}` });
      await saveDomain({ domain, target, status: "ok", step: "Through the Cloudflare Tunnel", expiresAt: null, error: null });
      return;
    }

    await step("Adding the DNS record");
    await upsertDnsRecord(cf.apiToken, zone.id, { type: "A", name: domain, content: await lanAddress(), proxied: false });
    await step("Getting the certificate from Let's Encrypt");
    const expiresAt = await issueCertificate(domain, cf.apiToken, zone.id);
    await writeFile(sitePath(domain), nginxSite(domain), { mode: 0o644 });
    await nginx.testAndReload();
    await saveDomain({ domain, target, status: "ok", step: "HTTPS renewed for you", expiresAt, error: null });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logServerAction({ level: "warn", layer: "service", action: "network.domain.failed", status: "error", message: `Domain ${domain}: ${message}`, error });
    await saveDomain({ domain, target, status: "failed", step: "Stopped", expiresAt: null, error: message });
  }
}

export async function addDomain(input: { domain?: unknown; target?: unknown }) {
  const domain = String(input.domain ?? "").trim().toLowerCase().replace(/\.$/, "");
  const target: DomainTarget = input.target === "internet" ? "internet" : "lan";
  if (!HOSTNAME.test(domain)) throw new DomainError("Type a full name, like homeio.example.com");
  const state = await readDomainsState();
  if (!state.cloudflare) throw new DomainError("Add a Cloudflare API token in Integrations › Cloudflare Tunnel first");
  const unavailable = target === "lan" ? state.lanAvailable : state.internetAvailable;
  if (unavailable) throw new DomainError(unavailable);
  if (state.domains.some((d) => d.domain === domain && d.status === "working")) throw new DomainError("Already on its way");
  if (state.domains.filter((d) => d.domain !== domain).length >= MAX_DOMAINS) throw new DomainError(`Up to ${MAX_DOMAINS} domains`);
  await saveDomain({ domain, target, status: "working", step: "Starting", expiresAt: null, error: null });
  void run(domain, target);
}

export async function removeDomain(domain: string) {
  const entry = (await readDomains()).find((d) => d.domain === domain);
  if (!entry) return;
  const cf = await getCloudflareTunnelConfig().catch(() => null);
  if (entry.target === "lan") {
    await rm(sitePath(domain), { force: true });
    await nginx.testAndReload().catch(() => undefined);
    await rm(path.join(/* turbopackIgnore: true */ CERT_ROOT, domain), { recursive: true, force: true });
    if (cf?.apiToken) {
      const zone = await findZone(cf.apiToken, domain).catch(() => null);
      if (zone) await deleteDnsRecords(cf.apiToken, zone.id, domain, "A").catch(() => undefined);
    }
  } else if (cf?.apiToken && cf.token) {
    const ids = decodeConnectorToken(cf.token);
    const zone = await findZone(cf.apiToken, domain).catch(() => null);
    if (ids && zone) await deleteTunnelRoute({ apiToken: cf.apiToken, ...ids, domain: zone.name, hostname: domain }).catch(() => undefined);
  }
  await saveDomain({ domain, remove: true });
}

/** Daily: renew the LAN certificates that have less than 30 days left, or that failed. */
export async function renewDueCertificates() {
  for (const entry of await readDomains()) {
    if (entry.target !== "lan" || entry.status === "working") continue;
    const due = !entry.expiresAt || Date.parse(entry.expiresAt) - Date.now() < RENEW_BEFORE_MS;
    if (due) await run(entry.domain, "lan");
  }
}

let renewTimer: NodeJS.Timeout | null = null;
export function startCertificateRenewal() {
  if (renewTimer) return;
  renewTimer = setInterval(() => void renewDueCertificates().catch(() => undefined), 24 * 3600 * 1000);
  renewTimer.unref();
}
