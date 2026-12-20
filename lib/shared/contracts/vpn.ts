/** Built-in WireGuard VPN, with <app>.<suffix> names for installed apps. Never carries a private key. */

export type VpnTunnel = "split" | "full";

export type VpnSettings = {
  /** UDP port forwarded on the router. */
  port: number;
  /** Address phones dial; empty means the detected public IP. */
  endpoint: string;
  /** Client subnet, the server takes its first address. */
  subnet: string;
  /** Apps answer as <app>.<suffix>. */
  suffix: string;
  /** DNS servers for every other name; empty uses the server's own. */
  upstream: string[];
  /** Whether connected devices may reach one another. */
  peerToPeer: boolean;
};

export type VpnPeer = {
  id: string;
  name: string;
  disabled: boolean;
  /** 10.8.0.2 */
  address: string;
  publicKey: string;
  tunnel: VpnTunnel;
  createdAt: string;
  /** From `wg show`, null when never seen or the server is off. */
  lastHandshake: string | null;
  rxBytes: number;
  txBytes: number;
  connected: boolean;
};

export type VpnStatus = {
  enabled: boolean;
  running: boolean;
  /** Why it is not running, in words for the page. */
  error: string | null;
  settings: VpnSettings;
  /** The endpoint written into client configs (custom, or the detected public IP). */
  endpoint: string | null;
  serverAddress: string;
  peers: VpnPeer[];
  /** A Pi-hole or AdGuard app on this server that answers other names when no upstream is set. */
  dnsApp: string | null;
  /** <app>.<suffix> for every installed app with a web page. */
  apps: { appId: string; name: string; host: string }[];
};

export const VPN_DEFAULTS: VpnSettings = {
  port: 51820,
  endpoint: "",
  subnet: "10.8.0.0/24",
  suffix: "home.arpa",
  upstream: [],
  peerToPeer: false,
};
