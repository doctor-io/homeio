import { BlockList, isIP } from "node:net";

/**
 * Set by server.ts on every request and upgrade, overwriting whatever the
 * client sent. Every place that needs the visitor's address reads this header
 * and nothing else.
 */
export const CLIENT_IP_HEADER = "x-homeio-client-ip";

// Hops we accept X-Forwarded-For from: loopback, private LANs, Tailscale's
// CGNAT range and link-local. ponytail: under Docker the peer is the bridge
// gateway (172.16/12), so a spoofed X-Forwarded-For still gets through there;
// a configurable trusted-proxy list is the upgrade if that matters.
const trusted = new BlockList();
trusted.addSubnet("127.0.0.0", 8, "ipv4");
trusted.addSubnet("10.0.0.0", 8, "ipv4");
trusted.addSubnet("172.16.0.0", 12, "ipv4");
trusted.addSubnet("192.168.0.0", 16, "ipv4");
trusted.addSubnet("100.64.0.0", 10, "ipv4");
trusted.addSubnet("169.254.0.0", 16, "ipv4");
trusted.addAddress("::1", "ipv6");
trusted.addSubnet("fc00::", 7, "ipv6");
trusted.addSubnet("fe80::", 10, "ipv6");

function normalize(raw: string | undefined | null) {
  let ip = raw?.trim() ?? "";
  if (/^::ffff:/i.test(ip) && isIP(ip.slice(7)) === 4) ip = ip.slice(7);
  return isIP(ip) ? ip : null;
}

function isTrusted(ip: string) {
  return trusted.check(ip, isIP(ip) === 4 ? "ipv4" : "ipv6");
}

/** A visitor on the LAN, the VPN or Tailscale, not from the internet. */
export function isLocalClient(ip: string) {
  return isIP(ip) !== 0 && isTrusted(ip);
}

/**
 * The visitor's address: walk X-Forwarded-For plus the socket peer from the
 * right and stop at the first hop that is not one of our own proxies. Only
 * when every hop is local (cloudflared on the LAN) is Cloudflare's header used.
 */
export function resolveClientIp(input: {
  peer?: string | null;
  forwardedFor?: string | null;
  cfConnectingIp?: string | null;
}) {
  const chain = [...(input.forwardedFor ?? "").split(","), input.peer]
    .map(normalize)
    .filter((ip): ip is string => ip !== null);
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    if (!isTrusted(chain[i]!)) return chain[i]!;
  }
  return normalize(input.cfConnectingIp) ?? chain[0] ?? "unknown";
}
