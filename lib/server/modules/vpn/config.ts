import { generateKeyPairSync, randomBytes } from "node:crypto";
import { toSubdomain } from "@/lib/shared/app-address";
import type { VpnSettings, VpnTunnel } from "@/lib/shared/contracts/vpn";

/**
 * Everything the VPN container runs from, generated from Homeio's own state:
 * the WireGuard interface, the client files, CoreDNS and its hosts file.
 * Pure functions, so a restart, an update or a reboot rebuilds the same thing.
 *
 * Clients live on their own interface (homeio0). Routing is only written here,
 * so an upstream exit later is one more interface with its own table, not an edit.
 */

export const IFACE = "homeio0";

export class VpnError extends Error {
  constructor(message: string, readonly statusCode = 400, readonly code = "vpn_error") {
    super(message);
  }
}

// --- keys ------------------------------------------------------------------

/** A WireGuard key pair: raw X25519 keys in base64, the last 32 bytes of the DER Node exports. */
export function generateKeyPair() {
  const { privateKey, publicKey } = generateKeyPairSync("x25519");
  const raw = (der: Buffer) => der.subarray(der.length - 32).toString("base64");
  return {
    privateKey: raw(privateKey.export({ type: "pkcs8", format: "der" })),
    publicKey: raw(publicKey.export({ type: "spki", format: "der" })),
  };
}

export const generatePresharedKey = () => randomBytes(32).toString("base64");

// --- addresses -------------------------------------------------------------

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const HOSTNAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;

const toInt = (ip: string) => ip.split(".").reduce((n, part) => n * 256 + Number(part), 0);
const toIp = (n: number) => [24, 16, 8, 0].map((shift) => Math.floor(n / 2 ** shift) % 256).join(".");

/** "10.8.0.0/24" → its network number and size. Throws on anything else. */
export function parseCidr(cidr: string) {
  const [ip, bits] = cidr.trim().split("/");
  const prefix = Number(bits);
  if (!ip || !IPV4.test(ip) || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) {
    throw new VpnError(`${cidr} is not a subnet, like 10.8.0.0/24`);
  }
  const size = 2 ** (32 - prefix);
  const network = toInt(ip) - (toInt(ip) % size);
  return { network, prefix, size, cidr: `${toIp(network)}/${prefix}` };
}

export const serverAddress = (subnet: string) => toIp(parseCidr(subnet).network + 1);

/** The first client address nobody holds, or null when the subnet is full. */
export function nextAddress(subnet: string, used: string[]) {
  const { network, size } = parseCidr(subnet);
  const taken = new Set(used);
  for (let n = network + 2; n < network + size - 1; n++) {
    if (!taken.has(toIp(n))) return toIp(n);
  }
  return null;
}

export function overlaps(a: string, b: string) {
  const x = parseCidr(a);
  const y = parseCidr(b);
  return x.network < y.network + y.size && y.network < x.network + x.size;
}

/** "192.168.1.38/24" (an interface address) → "192.168.1.0/24". */
export const lanSubnetOf = (address: string) => parseCidr(address).cidr;

// --- settings --------------------------------------------------------------

/** Subnets the clients' one must stay clear of: Tailscale's CGNAT range and the LAN. */
export const RESERVED_SUBNETS = ["100.64.0.0/10"];

export function validateSettings(input: VpnSettings, avoid: string[] = []): VpnSettings {
  const port = Number(input.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new VpnError("The port is a number from 1 to 65535");

  const endpoint = String(input.endpoint ?? "").trim().toLowerCase();
  if (endpoint && !IPV4.test(endpoint) && !HOSTNAME.test(endpoint)) {
    throw new VpnError("The address is a public IP or a name, like home.example.com");
  }

  const { cidr, prefix } = parseCidr(String(input.subnet ?? ""));
  if (prefix < 16 || prefix > 29) throw new VpnError("Use a subnet from /16 to /29");
  const privateRanges = ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"];
  if (!privateRanges.some((range) => overlaps(range, cidr) && parseCidr(range).prefix <= prefix)) {
    throw new VpnError("Use a private subnet (10.x, 172.16–31.x or 192.168.x)");
  }
  const clash = [...RESERVED_SUBNETS, ...avoid].find((other) => overlaps(other, cidr));
  if (clash) throw new VpnError(`${cidr} overlaps ${clash}, already used on this server`);

  const suffix = String(input.suffix ?? "").trim().toLowerCase().replace(/^\.+|\.+$/g, "");
  if (!HOSTNAME.test(suffix)) throw new VpnError("The suffix is a domain name, like home.arpa");
  // mDNS owns .local on Apple devices: names there never reach our DNS.
  if (suffix === "local" || suffix.endsWith(".local")) throw new VpnError(".local belongs to Bonjour; use home.arpa");

  const upstream = (input.upstream ?? []).map((s) => String(s).trim()).filter(Boolean);
  const badUpstream = upstream.find((s) => !IPV4.test(s.replace(/:\d+$/, "")));
  if (badUpstream) throw new VpnError(`${badUpstream} is not a DNS server address`);

  return { port, endpoint, subnet: cidr, suffix, upstream, peerToPeer: Boolean(input.peerToPeer) };
}

// --- files -----------------------------------------------------------------

type ServerPeer = { publicKey: string; presharedKey: string; address: string };

/**
 * One iptables rule, put on idempotently (a crash may have left it behind) and
 * taken off with the interface. `|| true`: wg-quick runs hooks under `set -e`,
 * so removing a rule that isn't there would stop the VPN from starting.
 */
function rule(spec: string) {
  return {
    up: `iptables ${spec.replace(/^(-t \w+ )?/, "$1-D ")} 2>/dev/null || true; iptables ${spec.replace(/^(-t \w+ )?/, "$1-I ")}`,
    down: `iptables ${spec.replace(/^(-t \w+ )?/, "$1-D ")} 2>/dev/null || true`,
  };
}

export function serverRules(settings: VpnSettings, redirectPort: number | null) {
  const address = serverAddress(settings.subnet);
  // Inserted at the top, so read bottom-up: the last one ends up first.
  const specs = [
    `INPUT -p udp --dport ${settings.port} -j ACCEPT`,
    `INPUT -i ${IFACE} -j ACCEPT`,
    `FORWARD -o ${IFACE} -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT`,
    `FORWARD -i ${IFACE} -j ACCEPT`,
    ...(settings.peerToPeer ? [] : [`FORWARD -i ${IFACE} -o ${IFACE} -j DROP`]),
    `-t nat POSTROUTING -s ${settings.subnet} ! -o ${IFACE} -j MASQUERADE`,
    // Docker installs: nothing holds :80, so names without a port go to Homeio's published port.
    ...(redirectPort && redirectPort !== 80
      ? [`-t nat PREROUTING -i ${IFACE} -d ${address} -p tcp --dport 80 -j REDIRECT --to-ports ${redirectPort}`]
      : []),
  ];
  return specs.map(rule);
}

export function serverConf(input: { settings: VpnSettings; privateKey: string; peers: ServerPeer[]; redirectPort: number | null }) {
  const { prefix } = parseCidr(input.settings.subnet);
  const rules = serverRules(input.settings, input.redirectPort);
  const lines = [
    "# Written by Homeio from its settings; changes here are lost.",
    "[Interface]",
    `Address = ${serverAddress(input.settings.subnet)}/${prefix}`,
    `ListenPort = ${input.settings.port}`,
    `PrivateKey = ${input.privateKey}`,
    ...rules.map((r) => `PostUp = ${r.up}`),
    ...rules.map((r) => `PostDown = ${r.down}`),
  ];
  for (const peer of input.peers) {
    lines.push("", "[Peer]", `PublicKey = ${peer.publicKey}`, `PresharedKey = ${peer.presharedKey}`, `AllowedIPs = ${peer.address}/32`);
  }
  return `${lines.join("\n")}\n`;
}

export function clientConf(input: {
  name: string;
  privateKey: string;
  presharedKey: string;
  address: string;
  tunnel: VpnTunnel;
  settings: VpnSettings;
  serverPublicKey: string;
  endpoint: string;
  lanSubnets: string[];
}) {
  const allowed =
    input.tunnel === "full"
      ? ["0.0.0.0/0", "::/0"]
      : [input.settings.subnet, ...input.lanSubnets.filter((lan) => !overlaps(lan, input.settings.subnet))];
  const host = input.endpoint.includes(":") && !input.endpoint.startsWith("[") ? `[${input.endpoint}]` : input.endpoint;
  return [
    `# ${input.name.replace(/[\r\n]/g, " ")}: Homeio VPN`,
    "[Interface]",
    `PrivateKey = ${input.privateKey}`,
    `Address = ${input.address}/32`,
    `DNS = ${serverAddress(input.settings.subnet)}`,
    "",
    "[Peer]",
    `PublicKey = ${input.serverPublicKey}`,
    `PresharedKey = ${input.presharedKey}`,
    `Endpoint = ${host}:${input.settings.port}`,
    `AllowedIPs = ${[...new Set(allowed)].join(", ")}`,
    "PersistentKeepalive = 25",
    "",
  ].join("\n");
}

export const appHost = (appId: string, suffix: string) => `${toSubdomain(appId)}.${suffix}`;

/** One line per app: the server's VPN address, so every name lands on nginx/Homeio and the app gate. */
export function hostsFile(appIds: string[], settings: VpnSettings) {
  const address = serverAddress(settings.subnet);
  const names = [...new Set(appIds.map((id) => appHost(id, settings.suffix)).filter((h) => !h.startsWith(".")))];
  return names.map((host) => `${address} ${host}\n`).join("");
}

/**
 * CoreDNS on the VPN address only, clear of anything on :53 on the LAN
 * (systemd-resolved, Pi-hole, AdGuard). The hosts file is re-read every few
 * seconds, so installing an app needs no restart.
 */
export function corefile(settings: VpnSettings, hostsPath: string) {
  const upstream = settings.upstream.length > 0 ? settings.upstream.join(" ") : "/etc/resolv.conf";
  return `. {
    bind ${serverAddress(settings.subnet)}
    hosts ${hostsPath} {
        reload 5s
        fallthrough
    }
    forward . ${upstream}
    cache 30
    errors
}
`;
}
