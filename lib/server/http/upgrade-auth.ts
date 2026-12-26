import type { IncomingMessage } from "http";
import type { Duplex } from "stream";
import { originMatchesHost } from "@/lib/server/http/same-origin";

/**
 * Browsers send cookies on a WebSocket handshake from any page on the same
 * site -- including another app on this server's IP at a different port. A
 * root shell must only open for Homeio's own pages, so the Origin has to name
 * the host the request came in on. Clients that send no Origin are not
 * browsers and still need the session cookie.
 */
export function isSameOriginUpgrade(request: IncomingMessage): boolean {
  const origin = request.headers.origin;
  if (!origin) return true;

  return originMatchesHost(origin, (name) => {
    const value = request.headers[name];
    return Array.isArray(value) ? value.join(",") : value;
  });
}

export function parseCookies(headerValue: string | undefined) {
  if (!headerValue) return {} as Record<string, string>;
  const parsed: Record<string, string> = {};
  for (const segment of headerValue.split(";")) {
    const [rawKey, ...rawValueParts] = segment.split("=");
    const key = rawKey?.trim();
    if (!key) continue;
    const rawValue = rawValueParts.join("=").trim();
    if (!rawValue) continue;
    try {
      parsed[key] = decodeURIComponent(rawValue);
    } catch {
      parsed[key] = rawValue;
    }
  }
  return parsed;
}

export function closeUpgradeSocket(socket: Duplex, statusCode: number, message: string) {
  socket.write(
    `HTTP/1.1 ${statusCode} ${message}\r\nConnection: close\r\nContent-Type: application/json\r\n\r\n${JSON.stringify({
      error: message,
    })}`,
  );
  socket.destroy();
}
