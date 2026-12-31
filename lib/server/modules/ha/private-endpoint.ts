import "server-only";

import { isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { z } from "zod";
import { ClusterStateError } from "./state";

export type PrivateEndpoint = { host: string; port: number };

/** Literal addresses only: LAN RFC1918, CGNAT (e.g. an existing Tailscale
 * tailnet), IPv6 ULA, and loopback for local testing. A CGNAT address is not
 * evidence of Tailscale authentication; TLS identity is always required.
 * No wildcard, public IP, link-local zone, mapped IPv4 or DNS resolution. */
export function isPrivateAddress(host: string): boolean {
  if (host.includes("%")) return false;
  if (isIP(host) === 4) {
    const [a, b] = host.split(".").map(Number);
    return host === "127.0.0.1" || a === 10 || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  if (isIP(host) === 6) {
    if (host === "::1") return true;
    const first = Number.parseInt(host.split(":")[0], 16);
    return (first >= 0xfc00 && first <= 0xfdff);
  }
  return false;
}

const endpointSchema = z.strictObject({
  host: z.string().max(45).refine(isPrivateAddress),
  port: z.number().int().min(1024).max(65535),
});
export function parsePrivateEndpoint(input: unknown): PrivateEndpoint {
  const result = endpointSchema.safeParse(input);
  if (!result.success) throw new ClusterStateError("invalid");
  return result.data;
}

/** An explicit local interface must own the listening address at start. Do
 * not listen on all interfaces or silently fall back to a different path. */
export function assertLocalPrivateEndpoint(input: unknown): PrivateEndpoint {
  const endpoint = parsePrivateEndpoint(input);
  if (endpoint.host === "127.0.0.1" || endpoint.host === "::1") return endpoint;
  try {
    const local = Object.values(networkInterfaces()).flatMap(interfaces => interfaces ?? []);
    if (local.some(item => item.address === endpoint.host)) return endpoint;
  } catch {
    // Interface enumeration being unavailable is not proof of local ownership.
  }
  throw new ClusterStateError("conflict");
}

/** Dataset servers bind on the source node, not the remote control peer. */
export function localDatasetEndpoint(localHost: string | undefined, controlPort: number, index: number): PrivateEndpoint {
  if (!localHost || !Number.isSafeInteger(index) || index < 0) {
    throw new ClusterStateError("invalid");
  }
  return assertLocalPrivateEndpoint({ host: localHost, port: controlPort + 1 + index });
}
