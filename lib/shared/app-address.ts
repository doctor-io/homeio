/** Where an app's web page answers, seen from the page the user is on. */

export const REMOTE_ACCESS_ZONE = "homeio.me";

/** Subdomains are a DNS label: lowercase alphanumerics and dashes. */
export function toSubdomain(value: string) {
  const label = value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-");
  // Each run is now a single dash, so there is at most one to drop at each
  // end. Slicing instead of /-+$/ keeps this linear on hostile input.
  const start = label.startsWith("-") ? 1 : 0;
  const end = label.endsWith("-") ? label.length - 1 : label.length;
  return label.slice(start, Math.max(start, end)).slice(0, 63);
}

type PageLocation = Pick<Location, "protocol" | "hostname">;

function currentLocation(): PageLocation {
  return typeof window !== "undefined" ? window.location : { protocol: "http:", hostname: "localhost" };
}

/** <name>.homeio.me: the desktop opened through Remote access. */
function isRemoteAccessHost(hostname: string) {
  const labels = hostname.toLowerCase().split(".");
  return labels.length === 3 && hostname.toLowerCase().endsWith(`.${REMOTE_ACCESS_ZONE}`);
}

/**
 * The automatic address of an app Homeio installed. Through Remote access no
 * port is reachable: the relay serves each app on <app>.<name>.homeio.me
 * (the host the server builds in remote-access/service.ts). Everywhere else —
 * LAN, tailnet — the app's published port on the host the page came from.
 * `appId` is null for containers Homeio did not deploy: Remote access has no
 * address for them, so they keep host:port.
 */
export function autoAppUrl(appId: string | null, port: number, location: PageLocation = currentLocation()) {
  if (appId && isRemoteAccessHost(location.hostname)) {
    return `https://${toSubdomain(appId)}.${location.hostname.toLowerCase()}`;
  }
  return `${location.protocol}//${location.hostname}:${port}`;
}

/** The same address without the scheme, for a subtitle. */
export function autoAppHost(appId: string | null, port: number, location: PageLocation = currentLocation()) {
  return autoAppUrl(appId, port, location).replace(/^https?:\/\//, "");
}
