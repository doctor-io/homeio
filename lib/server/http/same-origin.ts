type HeaderReader = (name: string) => string | null | undefined;

/** Does the Origin name the host (and port) this request came in on? */
export function originMatchesHost(origin: string, header: HeaderReader): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false; // "null": a sandboxed frame, a file, a data: page
  }

  return [header("host"), header("x-forwarded-host")]
    .flatMap((value) => (value ?? "").split(","))
    .map((value) => value.trim())
    .filter(Boolean)
    .some((host) => {
      try {
        // Through URL, so "home:80" and "home" are the same http address.
        return new URL(`${url.protocol}//${host}`).host === url.host;
      } catch {
        return false;
      }
    });
}

/**
 * SameSite=Lax ignores the port: a page served by another app on this server
 * gets the session cookie sent along with its own POSTs. So a request that
 * changes something has to come from Homeio's own pages.
 *
 * Browsers say so themselves in Sec-Fetch-Site, but only over HTTPS and on
 * localhost; on plain HTTP the Origin is compared with the host. A request with
 * neither is not from a browser (curl, the mobile app) and carries no one
 * else's cookie.
 */
export function isSameOriginRequest(headers: Headers): boolean {
  const site = headers.get("sec-fetch-site");
  if (site) return site === "same-origin" || site === "none";

  const origin = headers.get("origin");
  return !origin || originMatchesHost(origin, (name) => headers.get(name));
}

export const CROSS_ORIGIN_ERROR = {
  error:
    "Homeio refused this action because it came from another address than its own. Behind a reverse proxy, pass the original Host header, port included.",
  code: "cross_origin",
};
