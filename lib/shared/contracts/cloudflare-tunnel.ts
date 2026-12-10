import type { AppPublicAccess } from "@/lib/shared/contracts/apps";

/** What the UI is allowed to know about the tunnel configuration. */
export type CloudflareTunnelConfigPublic = {
  enabled: boolean;
  domain: string;
  hasToken: boolean;
  /** An API token lets Homeio create the public hostname routes itself. */
  hasApiToken: boolean;
};

export type CloudflareTunnelConfigSaveRequest = {
  enabled: boolean;
  domain: string;
  /** Omit to keep the stored token, empty string to clear it. */
  token?: string;
  /** Same rules as token. Without it, routes must be created by hand. */
  apiToken?: string;
};

/** A cloudflared container on this host that is not Homeio's own connector. */
export type CloudflareOtherConnector = {
  name: string;
  running: boolean;
  /** True when it serves the tunnel Homeio is configured for; null when its token cannot be read. */
  sameTunnel: boolean | null;
};

/** Whether the cloudflared connector is actually up. */
export type CloudflareTunnelStatus = {
  installed: boolean;
  running: boolean;
  state: string | null;
  error: string | null;
  /** The container Homeio runs the connector in. */
  containerName: string;
  otherConnectors: CloudflareOtherConnector[];
};

/** One installed app as offered in the "expose through the tunnel" list. */
export type CloudflareTunnelAppExposure = {
  appId: string;
  name: string;
  iconUrl: string | null;
  /** Port the app's web UI listens on, null when it has none. */
  port: number | null;
  /** Subdomain in use, or the suggestion to prefill when not exposed yet. */
  subdomain: string;
  exposed: boolean;
  /** The public address this app resolves to, null until it is exposed. */
  publicUrl: string | null;
  /** "signed-in" sends it through Homeio, which asks for a Homeio sign-in first. */
  access: AppPublicAccess;
  /** Requests a minute one address may send; null for no limit. */
  rateLimit: number | null;
};

export type CloudflareTunnelExposureSaveRequest = {
  appId: string;
  exposed: boolean;
  subdomain?: string;
  /** Omit to keep the current choice. */
  access?: AppPublicAccess;
  /** Omit to keep, null to remove the limit. */
  rateLimit?: number | null;
};
