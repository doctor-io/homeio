import { isRemoteHost } from "@/lib/server/modules/remote-access/service";

export const runtime = "nodejs";

/**
 * Caddy's on-demand TLS asks here before it requests a certificate (?domain=).
 * 200 only for this server's own <name>.homeio.me and the apps opened from outside,
 * so nobody can make it burn the Let's Encrypt limit on made-up names.
 */
export async function GET(request: Request) {
  const domain = new URL(request.url).searchParams.get("domain") ?? "";
  return new Response(null, { status: (await isRemoteHost(domain).catch(() => false)) ? 200 : 404 });
}
