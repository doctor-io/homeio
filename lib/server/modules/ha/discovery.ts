import "server-only";

import { readFileSync } from "node:fs";
import { connect, isIP } from "node:net";
import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";

/**
 * Peer discovery for HA setup: find this node's own private addresses and
 * likely peer nodes, so the operator does not have to look up IPs by hand.
 *
 * Honesty boundary: a candidate only means "something answered a TCP
 * connect on the HA port at this private address". It is NOT proof the
 * peer is a Homeio node or the right node — identity is still pinned by
 * the join code (certificate pin + single-use token) during pairing.
 * Discovery never sends credentials or HA protocol messages; the probe is
 * a bare TCP connect that is closed immediately.
 */

export const HA_DISCOVERY_PORT = 47821;

export type HaAddressSource = "lan" | "tailscale";

export type HaLocalAddress = {
  host: string;
  source: HaAddressSource;
  /** OS interface name, e.g. "eth0" / "tailscale0". */
  interface: string;
};

export type HaPeerCandidate = {
  host: string;
  port: number;
  source: HaAddressSource;
  /** Tailscale hostname when known; LAN candidates have no label. */
  label?: string;
};

/** RFC1918 LAN vs Tailscale CGNAT (100.64.0.0/10). Loopback, link-local,
 * public and non-IPv4 addresses are not HA-reachable peer addresses. */
export function classifyPrivateIpv4(host: string): HaAddressSource | null {
  if (isIP(host) !== 4) return null;
  const [a, b] = host.split(".").map(Number);
  if (a === 100 && b >= 64 && b <= 127) return "tailscale";
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return "lan";
  return null;
}

export type NetworkInterfacesFn = () => NodeJS.Dict<NetworkInterfaceInfo[]>;

/** Container/VM bridge interfaces (docker0, br-…, veth…, virbr…). Their
 * addresses belong to a local bridge network the peer computer cannot
 * route to, so they must never win own-address auto-detect over a real
 * LAN/Tailscale address — a Docker host's 172.17.0.1 otherwise sorts
 * ahead of its 192.168.x LAN address and gets pre-filled as "this
 * computer", sending the join claim to an unreachable/wrong address. */
export function isBridgeInterface(name: string): boolean {
  return /^(docker|br-|veth|virbr|vmnet|vboxnet|cni|flannel|kube|podman|nerdctl)/i.test(name);
}

function addressRank(address: HaLocalAddress): number {
  if (address.source === "lan") return isBridgeInterface(address.interface) ? 2 : 0;
  return 1; // Tailscale: reachable from the peer, unlike a local bridge.
}

/** This node's own private IPv4 addresses, best own-address candidate
 * first: real LAN, then Tailscale, then container/VM bridges last. */
export function localAddresses(
  interfaces: NetworkInterfacesFn = networkInterfaces,
): HaLocalAddress[] {
  const found: HaLocalAddress[] = [];
  const seen = new Set<string>();
  let table: NodeJS.Dict<NetworkInterfaceInfo[]>;
  try {
    table = interfaces();
  } catch {
    return [];
  }
  for (const [name, entries] of Object.entries(table)) {
    for (const entry of entries ?? []) {
      if (entry.internal || entry.family !== "IPv4") continue;
      const source = classifyPrivateIpv4(entry.address);
      if (!source || seen.has(entry.address)) continue;
      seen.add(entry.address);
      found.push({ host: entry.address, source, interface: name });
    }
  }
  return found.sort((x, y) =>
    addressRank(x) === addressRank(y)
      ? compareIpv4(x.host, y.host)
      : addressRank(x) - addressRank(y));
}

/** Interface carrying the default route, from a Linux /proc/net/route
 * table. The peer is reached over this interface on a normal LAN setup,
 * so its address is the one the peer can route back to. */
export function parseDefaultRouteInterface(routeTable: string): string | undefined {
  let best: { iface: string; metric: number } | undefined;
  for (const line of routeTable.split("\n").slice(1)) {
    const fields = line.trim().split(/\s+/);
    // Iface Destination Gateway Flags RefCnt Use Metric Mask …
    if (fields.length < 8 || fields[1] !== "00000000") continue;
    const metric = Number(fields[6]);
    if (!Number.isFinite(metric)) continue;
    if (!best || metric < best.metric) best = { iface: fields[0], metric };
  }
  return best?.iface;
}

export function defaultRouteInterface(
  read: () => string = () => readFileSync("/proc/net/route", "utf8"),
): string | undefined {
  try {
    return parseDefaultRouteInterface(read());
  } catch {
    return undefined;
  }
}

/** Own address to pre-fill in setup. The default-route interface's
 * address wins when it is a real LAN/Tailscale address (inside a
 * container that is the container's own lab/LAN address); otherwise
 * LAN first, then Tailscale, bridges only as a last resort. Undefined
 * when the node has no private IPv4 address. A discovered peer address
 * is never an input here — only this node's own interfaces are. */
export function preferredLocalHost(
  addresses: HaLocalAddress[],
  defaultRouteIface?: string,
): string | undefined {
  if (defaultRouteIface) {
    const routed = addresses.find(a => a.interface === defaultRouteIface);
    if (routed && addressRank(routed) < 2) return routed.host;
  }
  return [...addresses].sort((x, y) =>
    addressRank(x) === addressRank(y)
      ? compareIpv4(x.host, y.host)
      : addressRank(x) - addressRank(y))[0]?.host;
}

/** This node's own address for setup: HOMEIO_HA_LISTEN_HOST exactly as
 * configured when set (the operator/lab pinned it — interface guessing
 * must never replace it with another address, e.g. the peer's), else
 * the auto-detected interface address. */
export function resolveOwnHost(input: {
  envHost?: string;
  addresses: HaLocalAddress[];
  defaultRouteIface?: string;
}): string | undefined {
  const envHost = input.envHost?.trim();
  if (envHost) return envHost;
  return preferredLocalHost(input.addresses, input.defaultRouteIface);
}

function compareIpv4(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 4; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
}

/** Parse `tailscale status --json`: online peers' Tailscale IPv4s, minus
 * this node's own. Unknown/malformed shapes yield no candidates. */
export function parseTailscaleStatus(status: unknown): { host: string; label?: string }[] {
  if (!status || typeof status !== "object") return [];
  const root = status as Record<string, unknown>;
  const selfIps = new Set(tailscaleIpv4s(root.Self));
  const peers = root.Peer;
  if (!peers || typeof peers !== "object") return [];
  const found: { host: string; label?: string }[] = [];
  const seen = new Set<string>();
  for (const peer of Object.values(peers as Record<string, unknown>)) {
    if (!peer || typeof peer !== "object") continue;
    const record = peer as Record<string, unknown>;
    if (record.Online !== true) continue;
    const label = tailscaleLabel(record);
    for (const host of tailscaleIpv4s(record)) {
      if (selfIps.has(host) || seen.has(host)) continue;
      seen.add(host);
      found.push(label ? { host, label } : { host });
    }
  }
  return found.sort((x, y) => compareIpv4(x.host, y.host));
}

function tailscaleIpv4s(node: unknown): string[] {
  if (!node || typeof node !== "object") return [];
  const ips = (node as Record<string, unknown>).TailscaleIPs;
  if (!Array.isArray(ips)) return [];
  return ips.filter((ip): ip is string =>
    typeof ip === "string" && classifyPrivateIpv4(ip) === "tailscale");
}

function tailscaleLabel(record: Record<string, unknown>): string | undefined {
  for (const key of ["HostName", "DNSName"]) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim().replace(/\.$/, "").slice(0, 128);
    }
  }
  return undefined;
}

export type TailscaleStatusRunner = () => Promise<unknown>;

/** `tailscale status --json` when the binary exists; any failure (missing
 * binary, daemon down, timeout, bad JSON) simply means no Tailscale peers. */
export const runTailscaleStatus: TailscaleStatusRunner = async () => {
  try {
    const { status } = await import("@/lib/server/platform/tailscale");
    return JSON.parse(await status());
  } catch { return null; }
};

/** /24 host addresses around each local LAN address, excluding this node's
 * own addresses and network/broadcast. Bounded to the first few distinct
 * subnets so a multi-homed box cannot turn discovery into a huge scan. */
export function lanScanTargets(
  addresses: HaLocalAddress[],
  maxSubnets = 4,
): string[] {
  const own = new Set(addresses.map(a => a.host));
  const subnets: string[] = [];
  for (const { host, source } of addresses) {
    if (source !== "lan") continue;
    const subnet = host.split(".").slice(0, 3).join(".");
    if (!subnets.includes(subnet) && subnets.length < maxSubnets) subnets.push(subnet);
  }
  const targets: string[] = [];
  for (const subnet of subnets) {
    for (let last = 1; last <= 254; last++) {
      const host = `${subnet}.${last}`;
      if (!own.has(host)) targets.push(host);
    }
  }
  return targets;
}

export type TcpProbe = (host: string, port: number, timeoutMs: number) => Promise<boolean>;

/** Bare TCP connect, closed immediately. True only if the port accepts. */
export const probeTcp: TcpProbe = (host, port, timeoutMs) =>
  new Promise(resolve => {
    const socket = connect({ host, port });
    let settled = false;
    const done = (open: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
  });

async function probeAll<T extends { host: string }>(
  items: T[],
  probe: TcpProbe,
  port: number,
  timeoutMs: number,
  concurrency: number,
): Promise<T[]> {
  const open: T[] = [];
  let next = 0;
  const workers = Array.from(
    { length: Math.max(1, Math.min(concurrency, items.length)) },
    async () => {
      while (next < items.length) {
        const item = items[next++];
        if (await probe(item.host, port, timeoutMs).catch(() => false)) open.push(item);
      }
    },
  );
  await Promise.all(workers);
  return open;
}

export type HaDiscoveryDeps = {
  interfaces?: NetworkInterfacesFn;
  runTailscale?: TailscaleStatusRunner;
  probe?: TcpProbe;
  port?: number;
  timeoutMs?: number;
  concurrency?: number;
  /** HOMEIO_HA_LISTEN_HOST when set: this node's own pinned address. It
   * may not appear in interface enumeration (published host address),
   * and must still never be reported as a discovered peer. */
  envHost?: string;
};

export type HaDiscovery = {
  localAddresses: HaLocalAddress[];
  candidates: HaPeerCandidate[];
};

/**
 * Discover likely HA peers: online Tailscale peers plus a TCP scan of the
 * local LAN /24(s), both filtered to hosts with the HA port open and with
 * this node's own addresses excluded. LAN candidates sort first (direct
 * path preferred), then Tailscale.
 */
export async function discoverHaPeers(deps: HaDiscoveryDeps = {}): Promise<HaDiscovery> {
  const port = deps.port ?? HA_DISCOVERY_PORT;
  const timeoutMs = deps.timeoutMs ?? 300;
  const concurrency = deps.concurrency ?? 64;
  const probe = deps.probe ?? probeTcp;
  const addresses = localAddresses(deps.interfaces);
  const own = new Set(addresses.map(a => a.host));
  const envHost = deps.envHost?.trim();
  if (envHost) own.add(envHost);

  const tailscalePeers = parseTailscaleStatus(
    await (deps.runTailscale ?? runTailscaleStatus)().catch(() => null),
  ).filter(peer => !own.has(peer.host));

  const [lanOpen, tailscaleOpen] = await Promise.all([
    probeAll(
      lanScanTargets(addresses).filter(host => !own.has(host)).map(host => ({ host })),
      probe, port, timeoutMs, concurrency,
    ),
    probeAll(tailscalePeers, probe, port, timeoutMs, concurrency),
  ]);

  const candidates: HaPeerCandidate[] = [
    ...lanOpen
      .sort((x, y) => compareIpv4(x.host, y.host))
      .map(({ host }) => ({ host, port, source: "lan" as const })),
    ...tailscaleOpen
      .sort((x, y) => compareIpv4(x.host, y.host))
      .map(peer => ({
        host: peer.host, port, source: "tailscale" as const,
        ...(peer.label ? { label: peer.label } : {}),
      })),
  ];
  return { localAddresses: addresses, candidates };
}
