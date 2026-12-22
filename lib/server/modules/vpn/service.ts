import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { dockerCall, dockerFailed, type DockerResponse } from "@/lib/server/modules/docker/engine";
import { logServerAction } from "@/lib/server/logging/logger";
import { listInstalledStacksFromDb } from "@/lib/server/modules/apps/stacks-repository";
import { clearAppGateCache } from "@/lib/server/modules/integrations/app-gate";
import { HOMEIO_COMPONENT_LABEL } from "@/lib/server/modules/integrations/cloudflared-connectors";
import { resolveHomeioOriginPort } from "@/lib/server/modules/integrations/cloudflare-tunnel-exposure";
import { getNetworkOverview } from "@/lib/server/modules/network/overview-service";
import { openSecret, readSetting, sealSecret, writeSetting } from "@/lib/server/modules/system/settings-store";
import {
  IFACE,
  VpnError,
  appHost,
  clientConf,
  corefile,
  generateKeyPair,
  generatePresharedKey,
  hostsFile,
  lanSubnetOf,
  nextAddress,
  serverAddress,
  serverConf,
  validateSettings,
} from "@/lib/server/modules/vpn/config";
import { VPN_DEFAULTS, type VpnPeer, type VpnSettings, type VpnStatus, type VpnTunnel } from "@/lib/shared/contracts/vpn";

export { VpnError };

/**
 * Built-in WireGuard VPN. One container next to Homeio, like cloudflared:
 * host network and NET_ADMIN, running wg-quick and CoreDNS from files Homeio
 * generates (config.ts). Homeio's settings are the only state; the container is
 * recreated from them whenever they change, and at boot when they differ from
 * what it runs.
 *
 * Every private key is sealed with sealSecret and only ever leaves the server
 * inside a client's .conf download. Nothing here logs a config.
 */

const CONTAINER = "homeio-vpn";
const COMPONENT = "vpn";
// Pinned: wg-quick, iptables and CoreDNS (Alpine packages) come from this image; its own init is not used.
const IMAGE = "ghcr.io/linuxserver/wireguard:1.0.20260223-r0-ls134";
const CONFIG_LABEL = "io.homeio.vpn-config";
const RUN = "/run/homeio";
const HOSTS = `${RUN}/hosts`;
const MAX_PEERS = 50;

type StoredPeer = {
  id: string;
  name: string;
  disabled: boolean;
  address: string;
  publicKey: string;
  privateKeySecret: string | null;
  presharedKeySecret: string | null;
  tunnel: VpnTunnel;
  createdAt: string;
};

type Stored = {
  enabled?: boolean;
  settings?: Partial<VpnSettings>;
  serverKeySecret?: string | null;
  serverPublicKey?: string;
  detectedEndpoint?: string | null;
  peers?: StoredPeer[];
};

async function read() {
  const stored = ((await readSetting("vpnJson")) ?? {}) as Stored;
  return {
    enabled: Boolean(stored.enabled),
    settings: { ...VPN_DEFAULTS, ...stored.settings } as VpnSettings,
    serverKeySecret: stored.serverKeySecret ?? null,
    serverPublicKey: stored.serverPublicKey ?? "",
    detectedEndpoint: stored.detectedEndpoint ?? null,
    peers: stored.peers ?? [],
  };
}
type State = Awaited<ReturnType<typeof read>>;

const save = (state: State) => writeSetting("vpnJson", state);

/** One change at a time: two quick clicks must not race two container rebuilds. */
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(task: () => Promise<T>): Promise<T> {
  const next = queue.then(task, task);
  queue = next.catch(() => undefined);
  return next;
}

function sealedOrThrow(stored: string | null, what: string) {
  const plain = openSecret(stored);
  if (!plain) {
    throw new VpnError(
      `The ${what} cannot be read: it was sealed with a different AUTH_SESSION_SECRET. Delete it and add it again.`,
      409,
      "secret_unreadable",
    );
  }
  return plain;
}

function ensureServerKey(state: State) {
  if (openSecret(state.serverKeySecret)) return state;
  const { privateKey, publicKey } = generateKeyPair();
  // A new server key means every existing client file is stale; peers keep their own keys.
  return { ...state, serverKeySecret: sealSecret(privateKey), serverPublicKey: publicKey };
}

// --- docker ----------------------------------------------------------------

const toError = (action: string, response: DockerResponse) =>
  new Error(`${action} failed (${response.statusCode}): ${response.body.slice(0, 300)}`);

type ContainerInfo = {
  RestartCount?: number;
  State?: { Running?: boolean; Restarting?: boolean };
  Config?: { Labels?: Record<string, string> };
};

async function inspect() {
  const response = await dockerCall(`/containers/${CONTAINER}/json`, { timeoutMs: 10_000 }).catch(() => null);
  if (!response || dockerFailed(response)) return null;
  return JSON.parse(response.body) as ContainerInfo;
}

/** Docker also says Running for a container it keeps restarting after a crash. */
const isUp = (container: ContainerInfo | null) => Boolean(container?.State?.Running && !container.State.Restarting);

/** Runs a command in the VPN container; a TTY keeps the output a plain string. */
async function exec(cmd: string[]) {
  const created = await dockerCall(`/containers/${CONTAINER}/exec`, {
    method: "POST",
    body: { Cmd: cmd, AttachStdout: true, AttachStderr: true, Tty: true },
    timeoutMs: 10_000,
  });
  if (dockerFailed(created)) throw toError("Running a command in the VPN", created);
  const { Id } = JSON.parse(created.body) as { Id: string };
  const started = await dockerCall(`/exec/${Id}/start`, { method: "POST", body: { Detach: false, Tty: true }, timeoutMs: 15_000 });
  if (dockerFailed(started)) throw toError("Running a command in the VPN", started);
  return started.body;
}

async function removeContainer() {
  // A clean stop first: the container shares the host's network, so killing it
  // would leave homeio0, its routes and rules open to every device.
  await dockerCall(`/containers/${CONTAINER}/stop?t=10`, { method: "POST", timeoutMs: 20_000 });
  const response = await dockerCall(`/containers/${CONTAINER}?force=true`, { method: "DELETE", timeoutMs: 30_000 });
  if (response.statusCode !== 404 && dockerFailed(response)) throw toError("Removing the VPN", response);
}

/** What the container's log says went wrong, in words someone can act on. */
export function explainFailure(log: string): string {
  if (/Operation not supported|Unknown device type|Protocol not supported/i.test(log)) {
    return "This server's kernel has no WireGuard. Linux 5.6 and later have it built in; on an older kernel install the wireguard package, then turn the VPN on again.";
  }
  if (/Operation not permitted|Permission denied/i.test(log)) {
    return "Docker did not give the VPN container network rights (NET_ADMIN). Rootless Docker and some hosts refuse it.";
  }
  if (/Address (already )?in use/i.test(log)) {
    return "Another program already uses the VPN port. Pick another port in the settings.";
  }
  if (/already exists/i.test(log)) return "A network interface named homeio0 already exists on this server.";
  return "The VPN stopped right after starting. Its log is in Monitor › Docker under homeio-vpn.";
}

async function containerLog() {
  const response = await dockerCall(`/containers/${CONTAINER}/logs?stdout=1&stderr=1&tail=40`, { timeoutMs: 10_000 }).catch(() => null);
  return response && !dockerFailed(response) ? response.body : "";
}

/** The server's subnets, read on the host network (inside the VPN container), so a Docker install sees the real LAN. */
async function hostSubnets(): Promise<string[]> {
  const out = await exec(["ip", "-4", "-o", "addr", "show"]).catch(() => "");
  const subnets: string[] = [];
  for (const line of out.split(/\r?\n/)) {
    const match = line.match(/^\d+:\s+(\S+)\s+inet\s+(\S+)/);
    if (!match || /^(lo|docker\d*|br-|veth|homeio|tailscale|wg)/.test(match[1]!)) continue;
    try {
      subnets.push(lanSubnetOf(match[2]!));
    } catch {
      /* not an address we route */
    }
  }
  if (subnets.length === 0) {
    // VPN not running yet: what Homeio itself sees (the host's on a server install).
    const overview = await getNetworkOverview().catch(() => null);
    for (const i of overview?.inContainer ? [] : (overview?.interfaces ?? [])) {
      if (i.up && i.ip4 && i.kind !== "vpn") subnets.push(lanSubnetOf(i.ip4.includes("/") ? i.ip4 : `${i.ip4}/24`));
    }
  }
  return [...new Set(subnets)];
}

async function installedApps() {
  const stacks = await listInstalledStacksFromDb().catch(() => []);
  return stacks.filter((s) => s.status === "installed" && s.webUiPort);
}

/**
 * DNS for every other name: the user's list, else a Pi-hole or AdGuard this
 * server runs (it answers on the host's :53), else the server's own resolvers.
 */
async function findDnsApp() {
  const stacks = await listInstalledStacksFromDb().catch(() => []);
  const app = stacks.find((s) => s.status === "installed" && /^(pi-?hole|adguard)/i.test(s.appId));
  return app ? app.displayName || app.templateName || app.appId : null;
}

async function effectiveSettings(state: State): Promise<VpnSettings> {
  if (state.settings.upstream.length > 0) return state.settings;
  return (await findDnsApp()) ? { ...state.settings, upstream: ["127.0.0.1"] } : state.settings;
}

async function desiredFiles(state: State) {
  const settings = await effectiveSettings(state);
  const peers = state.peers
    .filter((p) => !p.disabled)
    .map((p) => ({
      publicKey: p.publicKey,
      presharedKey: sealedOrThrow(p.presharedKeySecret, `key of ${p.name}`),
      address: p.address,
    }));
  const wg = serverConf({
    settings,
    privateKey: sealedOrThrow(state.serverKeySecret, "server key"),
    peers,
    redirectPort: resolveHomeioOriginPort(),
  });
  const dns = corefile(settings, HOSTS);
  const hosts = hostsFile((await installedApps()).map((s) => s.appId), settings);
  // Hosts left out: they change with apps and are pushed live, not by a rebuild.
  const hash = createHash("sha256").update(IMAGE).update(wg).update(dns).digest("hex").slice(0, 16);
  return { wg, dns, hosts, hash };
}

/** The files go in through the environment, so nothing is mounted from a host path (Docker installs see other paths). */
const SCRIPT = [
  "set -e",
  `mkdir -p ${RUN} && chmod 700 ${RUN}`,
  `umask 077; printf '%s' "$HOMEIO_WG" > ${RUN}/${IFACE}.conf`,
  `printf '%s' "$HOMEIO_COREFILE" > ${RUN}/Corefile`,
  `printf '%s' "$HOMEIO_HOSTS" > ${HOSTS}`,
  "unset HOMEIO_WG",
  // Same iptables backend as the host's Docker, or our rules sit in a table nobody reads.
  "if iptables-legacy -S DOCKER >/dev/null 2>&1 && ! iptables-nft -S DOCKER >/dev/null 2>&1; then ln -sf \"$(command -v iptables-legacy)\" /usr/local/bin/iptables; fi",
  // Left behind by a crash: wg-quick refuses an interface that exists.
  `ip link del ${IFACE} 2>/dev/null || true`,
  `wg-quick up ${RUN}/${IFACE}.conf`,
  `trap 'wg-quick down ${RUN}/${IFACE}.conf; exit 0' TERM INT`,
  `coredns -conf ${RUN}/Corefile & wait $!`,
  `wg-quick down ${RUN}/${IFACE}.conf`,
].join("\n");

async function startContainer(state: State) {
  const files = await desiredFiles(state);
  // Only when missing: a device can be added or removed while the internet is down.
  if (dockerFailed(await dockerCall(`/images/${IMAGE}/json`, { timeoutMs: 10_000 }))) {
    const pulled = await dockerCall(`/images/create?fromImage=${encodeURIComponent(IMAGE)}`, { method: "POST", timeoutMs: 300_000 });
    if (dockerFailed(pulled)) throw toError("Downloading the VPN image", pulled);
  }
  await removeContainer();
  const created = await dockerCall(`/containers/create?name=${CONTAINER}`, {
    method: "POST",
    body: {
      Image: IMAGE,
      Entrypoint: ["/bin/bash", "-c"],
      Cmd: [SCRIPT],
      Env: [`HOMEIO_WG=${files.wg}`, `HOMEIO_COREFILE=${files.dns}`, `HOMEIO_HOSTS=${files.hosts}`],
      Tty: true,
      Labels: { [HOMEIO_COMPONENT_LABEL]: COMPONENT, [CONFIG_LABEL]: files.hash },
      HostConfig: {
        NetworkMode: "host",
        CapAdd: ["NET_ADMIN"],
        RestartPolicy: { Name: "unless-stopped" },
      },
    },
    timeoutMs: 60_000,
  });
  if (dockerFailed(created)) throw toError("Creating the VPN container", created);
  const started = await dockerCall(`/containers/${CONTAINER}/start`, { method: "POST", timeoutMs: 60_000 });
  if (dockerFailed(started)) throw toError("Starting the VPN container", started);

  // wg-quick fails within a second when the kernel or Docker says no.
  await new Promise((resolve) => setTimeout(resolve, 2_500));
  const container = await inspect();
  if (!isUp(container) || container?.RestartCount) {
    const reason = explainFailure(await containerLog());
    await removeContainer();
    throw new VpnError(reason, 422, "vpn_failed");
  }
  logServerAction({ level: "info", layer: "service", action: "vpn.start", status: "success", message: "VPN container started" });
}

/** The public address phones dial, asked of a public echo service; null offline. */
async function detectPublicIp(): Promise<string | null> {
  const ip = await fetch("https://api.ipify.org", { signal: AbortSignal.timeout(8_000) })
    .then((r) => (r.ok ? r.text() : ""), () => "");
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(ip.trim()) ? ip.trim() : null;
}

// --- status ----------------------------------------------------------------

type PeerStats = { handshake: number; rx: number; tx: number };

/** `wg show` without the dump: handshakes and traffic only, never a key beyond the public ones. */
async function peerStats(): Promise<Map<string, PeerStats>> {
  const out = await exec(["sh", "-c", `wg show ${IFACE} latest-handshakes; echo ---; wg show ${IFACE} transfer`]).catch(() => "");
  const [handshakes = "", transfer = ""] = out.split("---");
  const stats = new Map<string, PeerStats>();
  for (const line of handshakes.trim().split(/\r?\n/)) {
    const [key, at] = line.trim().split(/\s+/);
    if (key) stats.set(key, { handshake: Number(at) || 0, rx: 0, tx: 0 });
  }
  for (const line of transfer.trim().split(/\r?\n/)) {
    const [key, rx, tx] = line.trim().split(/\s+/);
    const entry = key ? stats.get(key) : undefined;
    if (entry) Object.assign(entry, { rx: Number(rx) || 0, tx: Number(tx) || 0 });
  }
  return stats;
}

function toPublicPeer(peer: StoredPeer, stats?: PeerStats): VpnPeer {
  const handshake = stats?.handshake ? new Date(stats.handshake * 1000) : null;
  return {
    id: peer.id,
    name: peer.name,
    disabled: peer.disabled,
    address: peer.address,
    publicKey: peer.publicKey,
    tunnel: peer.tunnel,
    createdAt: peer.createdAt,
    lastHandshake: handshake?.toISOString() ?? null,
    rxBytes: stats?.rx ?? 0,
    txBytes: stats?.tx ?? 0,
    // WireGuard re-handshakes every 2 minutes while traffic flows.
    connected: Boolean(handshake && Date.now() - handshake.getTime() < 3 * 60_000),
  };
}

export async function getVpnStatus(): Promise<VpnStatus> {
  const state = await read();
  const container = state.enabled ? await inspect() : null;
  const running = isUp(container);
  const stats = running ? await peerStats() : new Map<string, PeerStats>();
  const apps = (await installedApps()).map((s) => ({
    appId: s.appId,
    name: s.displayName || s.templateName || s.appId,
    host: appHost(s.appId, state.settings.suffix),
  }));
  return {
    enabled: state.enabled,
    running,
    error: state.enabled && !running ? (container ? explainFailure(await containerLog()) : "The VPN container is missing. Turn the VPN off and on again.") : null,
    settings: state.settings,
    endpoint: state.settings.endpoint || state.detectedEndpoint,
    serverAddress: serverAddress(state.settings.subnet),
    peers: state.peers.map((p) => toPublicPeer(p, stats.get(p.publicKey))),
    dnsApp: await findDnsApp(),
    apps,
  };
}

// --- changes ---------------------------------------------------------------

/** Rebuilds the container when the VPN is on; a stored change is kept even if that fails. */
async function apply(state: State) {
  await save(state);
  if (state.enabled) await startContainer(state);
}

export const enableVpn = () =>
  serial(async () => {
    let state = ensureServerKey(await read());
    validateSettings(state.settings, await hostSubnets());
    if (!state.settings.endpoint) state = { ...state, detectedEndpoint: (await detectPublicIp()) ?? state.detectedEndpoint };
    await save(state);
    await startContainer(state);
    await save({ ...state, enabled: true });
    clearAppGateCache();
    return getVpnStatus();
  });

export const disableVpn = () =>
  serial(async () => {
    await removeContainer();
    await save({ ...(await read()), enabled: false });
    clearAppGateCache();
    return getVpnStatus();
  });

export const saveVpnSettings = (input: VpnSettings) =>
  serial(async () => {
    const state = await read();
    const avoid = state.enabled && isUp(await inspect()) ? await hostSubnets() : [];
    const settings = validateSettings({ ...state.settings, ...input }, avoid.filter((s) => s !== state.settings.subnet));
    let peers = state.peers;
    if (settings.subnet !== state.settings.subnet) {
      // Renumber every peer into the new subnet; their files must be downloaded again.
      const used: string[] = [];
      peers = peers.map((p) => {
        const address = nextAddress(settings.subnet, used);
        if (!address) throw new VpnError("The new subnet is too small for every device");
        used.push(address);
        return { ...p, address };
      });
    }
    const detectedEndpoint = settings.endpoint ? state.detectedEndpoint : ((await detectPublicIp()) ?? state.detectedEndpoint);
    await apply({ ...state, settings, peers, detectedEndpoint });
    clearAppGateCache();
    return getVpnStatus();
  });

const NAME_MAX = 40;
function cleanName(name: unknown) {
  const text = String(name ?? "").replace(/[\r\n\t]/g, " ").trim().slice(0, NAME_MAX);
  if (!text) throw new VpnError("Give the device a name");
  return text;
}
const cleanTunnel = (tunnel: unknown): VpnTunnel => (tunnel === "full" ? "full" : "split");

export const addVpnPeer = (input: { name?: unknown; tunnel?: unknown }) =>
  serial(async () => {
    const state = ensureServerKey(await read());
    if (state.peers.length >= MAX_PEERS) throw new VpnError(`Up to ${MAX_PEERS} devices`);
    const name = cleanName(input.name);
    if (state.peers.some((p) => p.name.toLowerCase() === name.toLowerCase())) throw new VpnError("A device already has this name");
    const address = nextAddress(state.settings.subnet, state.peers.map((p) => p.address));
    if (!address) throw new VpnError("The VPN subnet is full. Choose a larger one in the settings.");
    const keys = generateKeyPair();
    const peer: StoredPeer = {
      id: randomUUID(),
      name,
      disabled: false,
      address,
      publicKey: keys.publicKey,
      privateKeySecret: sealSecret(keys.privateKey),
      presharedKeySecret: sealSecret(generatePresharedKey()),
      tunnel: cleanTunnel(input.tunnel),
      createdAt: new Date().toISOString(),
    };
    await apply({ ...state, peers: [...state.peers, peer] });
    return toPublicPeer(peer);
  });

function findPeer(state: State, id: string) {
  const peer = state.peers.find((p) => p.id === id);
  if (!peer) throw new VpnError("No such device", 404, "not_found");
  return peer;
}

export const updateVpnPeer = (id: string, input: { name?: unknown; disabled?: unknown; tunnel?: unknown }) =>
  serial(async () => {
    const state = await read();
    const peer = findPeer(state, id);
    const next = {
      ...peer,
      ...(input.name !== undefined ? { name: cleanName(input.name) } : {}),
      ...(typeof input.disabled === "boolean" ? { disabled: input.disabled } : {}),
      ...(input.tunnel !== undefined ? { tunnel: cleanTunnel(input.tunnel) } : {}),
    };
    if (state.peers.some((p) => p.id !== id && p.name.toLowerCase() === next.name.toLowerCase())) {
      throw new VpnError("A device already has this name");
    }
    const peers = state.peers.map((p) => (p.id === id ? next : p));
    // A name or the tunnel only lives in the client file: no rebuild.
    if (next.disabled !== peer.disabled) await apply({ ...state, peers });
    else await save({ ...state, peers });
    return toPublicPeer(next);
  });

export const deleteVpnPeer = (id: string) =>
  serial(async () => {
    const state = await read();
    findPeer(state, id);
    await apply({ ...state, peers: state.peers.filter((p) => p.id !== id) });
  });

/** The device's .conf, the only place its private key ever leaves the server. */
export async function vpnPeerConfig(id: string) {
  const state = await read();
  const peer = findPeer(state, id);
  const endpoint = state.settings.endpoint || state.detectedEndpoint;
  if (!endpoint) throw new VpnError("The public address could not be found. Type it in the settings.", 409, "no_endpoint");
  if (!state.serverPublicKey) throw new VpnError("Turn the VPN on first", 409, "vpn_off");
  const running = state.enabled && isUp(await inspect());
  const conf = clientConf({
    name: peer.name,
    privateKey: sealedOrThrow(peer.privateKeySecret, `key of ${peer.name}`),
    presharedKey: sealedOrThrow(peer.presharedKeySecret, `key of ${peer.name}`),
    address: peer.address,
    tunnel: peer.tunnel,
    settings: state.settings,
    serverPublicKey: state.serverPublicKey,
    endpoint,
    lanSubnets: running ? await hostSubnets() : [],
  });
  return { name: peer.name, conf };
}

// --- apps and boot ---------------------------------------------------------

/** <app>.<suffix> → appId for the app gate, while the VPN is on. */
export async function vpnGateHosts(): Promise<Map<string, string>> {
  const state = await read().catch(() => null);
  if (!state?.enabled) return new Map();
  return new Map((await installedApps()).map((s) => [appHost(s.appId, state.settings.suffix).toLowerCase(), s.appId]));
}

/** Rewrites the names after an app is installed, removed or renamed; CoreDNS picks the file up within seconds. */
export async function syncVpnHosts() {
  const state = await read();
  if (!state.enabled || !isUp(await inspect())) return;
  const hosts = hostsFile((await installedApps()).map((s) => s.appId), state.settings);
  await exec(["sh", "-c", `printf '%s' "$1" > ${HOSTS}.tmp && mv ${HOSTS}.tmp ${HOSTS}`, "sh", hosts]);
}

/** At start: rebuild the container if this version generates something else, else refresh the names. */
export async function ensureVpn() {
  return serial(async () => {
    const state = await read();
    if (!state.enabled) return;
    const container = await inspect();
    const { hash } = await desiredFiles(state);
    if (container?.Config?.Labels?.[CONFIG_LABEL] !== hash) await startContainer(state);
    else await syncVpnHosts();
  }).catch((error) => {
    logServerAction({ level: "warn", layer: "service", action: "vpn.ensure", status: "error", message: "VPN could not be started at boot", error });
  });
}
