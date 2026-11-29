import "server-only";

import { readFileSync } from "node:fs";
import { networkInterfaces } from "node:os";

import {
  listInstalledStacksFromDb,
  patchInstalledStackMeta,
} from "@/lib/server/modules/apps/stacks-repository";
import { getCloudflareTunnelConfig } from "@/lib/server/modules/integrations/cloudflare-tunnel-config";
import {
  createTunnelRoute,
  decodeConnectorToken,
  deleteTunnelRoute,
} from "@/lib/server/modules/integrations/cloudflare-api";
import type { CloudflareTunnelAppExposure } from "@/lib/shared/contracts/cloudflare-tunnel";
import { clearAppGateCache, needsGate } from "@/lib/server/modules/integrations/app-gate";
import { isContainerRuntime } from "@/lib/server/modules/system/update-service";
import type { InstalledStackConfig } from "@/lib/shared/contracts/apps";

/**
 * Where the tunnel should send traffic for an app.
 *
 * Not localhost: a tunnel can have connectors on several machines, and
 * Cloudflare spreads requests across them. A connector elsewhere resolves
 * localhost to itself and answers 502. The LAN address works from any of them.
 * HOMEIO_TUNNEL_ORIGIN_HOST overrides it where that guess cannot be right.
 */
export function resolveOriginHost() {
  const override = process.env.HOMEIO_TUNNEL_ORIGIN_HOST?.trim();
  if (override) return override;

  for (const addresses of Object.values(networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family !== "IPv4" || address.internal) continue;
      return address.address;
    }
  }

  return "localhost";
}

/** The default gateway from /proc/net/route (little-endian hex), or null. */
export function defaultGateway(routeTable: string) {
  for (const line of routeTable.split("\n").slice(1)) {
    const [, destination, gateway] = line.trim().split(/\s+/);
    if (destination !== "00000000" || !gateway || gateway === "00000000") continue;
    return [6, 4, 2, 0].map((i) => parseInt(gateway.slice(i, i + 2), 16)).join(".");
  }
  return null;
}

let appHost: string | undefined;

/**
 * Where Homeio itself (the app gate) reaches an app's published port. On a
 * script install that is this machine. In Docker, this container's own address
 * has none of the host's published ports, so it is the bridge gateway, which is
 * the host. HOMEIO_TUNNEL_ORIGIN_HOST overrides both.
 */
export function resolveAppHost() {
  if (appHost !== undefined) return appHost;
  const override = process.env.HOMEIO_TUNNEL_ORIGIN_HOST?.trim();
  let gateway: string | null = null;
  if (!override && isContainerRuntime()) {
    try {
      gateway = defaultGateway(readFileSync("/proc/net/route", "utf8"));
    } catch {
      // Not Linux: keep the guess below.
    }
  }
  appHost = override || gateway || resolveOriginHost();
  return appHost;
}

/**
 * Where the tunnel reaches Homeio itself, for apps it gates: nginx on 80 for a
 * script install, the published port of the Docker image otherwise.
 * HOMEIO_TUNNEL_HOMEIO_PORT overrides it when that port was changed.
 */
export function resolveHomeioOriginPort() {
  const override = Number(process.env.HOMEIO_TUNNEL_HOMEIO_PORT);
  if (Number.isInteger(override) && override > 0) return override;
  return isContainerRuntime() ? 12026 : 80;
}

/** Subdomains are a DNS label: lowercase alphanumerics and dashes. */
export function toSubdomain(value: string) {
  const label = value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-");
  // Each run is now a single dash, so there is at most one to drop at each
  // end. Slicing instead of /-+$/ keeps this linear on hostile input.
  const start = label.startsWith("-") ? 1 : 0;
  const end = label.endsWith("-") ? label.length - 1 : label.length;
  return label.slice(start, Math.max(start, end)).slice(0, 63);
}

export function buildTunnelUrl(subdomain: string, domain: string) {
  const label = toSubdomain(subdomain);
  if (!label || !domain) return null;
  return `https://${label}.${domain}`;
}

function suggestSubdomain(stack: InstalledStackConfig) {
  return (
    toSubdomain(stack.tunnelSubdomain ?? "") ||
    toSubdomain(stack.displayName ?? "") ||
    toSubdomain(stack.templateName) ||
    toSubdomain(stack.appId)
  );
}

export async function listCloudflareTunnelExposures(): Promise<CloudflareTunnelAppExposure[]> {
  const [config, stacks] = await Promise.all([
    getCloudflareTunnelConfig(),
    listInstalledStacksFromDb(),
  ]);

  return stacks
    .filter((stack) => stack.status === "installed")
    .map((stack) => {
      const subdomain = suggestSubdomain(stack);
      const exposed = Boolean(stack.tunnelSubdomain);

      return {
        appId: stack.appId,
        name: stack.displayName || stack.templateName || stack.appId,
        iconUrl: stack.iconUrl ?? null,
        port: stack.webUiPort,
        subdomain,
        exposed,
        publicUrl: exposed ? buildTunnelUrl(subdomain, config.domain) : null,
        access: stack.publicAccess ?? "anyone",
        rateLimit: stack.publicRateLimit ?? null,
      };
    })
    .sort((left, right) => left.name.localeCompare(right.name));
}

/**
 * Publish or unpublish one app. Exposing it fills in the app's link, which is
 * the whole point: the operator should not have to retype the address the
 * tunnel already serves.
 */
export async function saveCloudflareTunnelExposure(input: {
  appId: string;
  exposed: boolean;
  subdomain?: string;
  access?: "anyone" | "signed-in";
  rateLimit?: number | null;
}): Promise<CloudflareTunnelAppExposure> {
  const config = await getCloudflareTunnelConfig();
  const stacks = await listInstalledStacksFromDb();
  const stack = stacks.find((entry) => entry.appId === input.appId);

  if (!stack) {
    throw new Error("App not found");
  }

  if (input.exposed && !config.domain) {
    throw new Error("Set the tunnel domain before exposing an app");
  }

  const subdomain = toSubdomain(input.subdomain ?? "") || suggestSubdomain(stack);
  const access = input.access ?? stack.publicAccess ?? "anyone";
  const rateLimit = input.rateLimit === undefined ? (stack.publicRateLimit ?? null) : input.rateLimit;
  if (rateLimit !== null && (!Number.isInteger(rateLimit) || rateLimit < 1 || rateLimit > 10_000)) {
    throw new Error("The rate limit is a number of requests a minute, from 1 to 10000");
  }
  const gated = needsGate({ publicAccess: access, publicRateLimit: rateLimit });

  if (input.exposed && !subdomain) {
    throw new Error("Could not derive a subdomain for this app");
  }

  const publicUrl = input.exposed ? buildTunnelUrl(subdomain, config.domain) : null;

  // Only reclaim the link when it is one we set. A link typed by hand stays.
  const previousTunnelUrl = stack.tunnelSubdomain
    ? buildTunnelUrl(stack.tunnelSubdomain, config.domain)
    : null;
  const linkIsOurs = stack.webUiUrl !== null && stack.webUiUrl === previousTunnelUrl;

  // With an API token Homeio owns the route end to end; without one it only
  // records the mapping and the operator adds the hostname by hand.
  const identifiers = config.token ? decodeConnectorToken(config.token) : null;
  if (config.apiToken && identifiers) {
    const hostname = `${input.exposed ? subdomain : stack.tunnelSubdomain}.${config.domain}`;
    const route = {
      apiToken: config.apiToken,
      accountId: identifiers.accountId,
      tunnelId: identifiers.tunnelId,
      domain: config.domain,
      hostname,
    };

    if (input.exposed && stack.webUiPort) {
      await createTunnelRoute({
        ...route,
        // A gated app goes through Homeio, which checks the visitor and passes it on.
        service: `http://${resolveOriginHost()}:${gated ? resolveHomeioOriginPort() : stack.webUiPort}`,
      });
    } else if (!input.exposed && stack.tunnelSubdomain) {
      await deleteTunnelRoute(route);
    }
  }

  await patchInstalledStackMeta(input.appId, {
    tunnelSubdomain: input.exposed ? subdomain : null,
    publicAccess: access,
    publicRateLimit: rateLimit,
    ...(input.exposed
      ? { webUiUrl: publicUrl }
      : linkIsOurs
        ? { webUiUrl: null }
        : {}),
  });
  clearAppGateCache();

  return {
    appId: stack.appId,
    name: stack.displayName || stack.templateName || stack.appId,
    iconUrl: stack.iconUrl ?? null,
    port: stack.webUiPort,
    subdomain,
    exposed: input.exposed,
    publicUrl,
    access,
    rateLimit,
  };
}
