import { handleApiAction } from "@/lib/server/http/api-route";
import { vpnAction, vpnJson } from "@/lib/server/modules/vpn/route-helpers";
import { disableVpn, enableVpn, getVpnStatus } from "@/lib/server/modules/vpn/service";

export const runtime = "nodejs";

/** GET /api/v1/vpn: state, settings, devices with handshake and traffic, app names. */
export const GET = (request: Request) => handleApiAction(request, { ...vpnAction("get"), level: "debug" }, () => vpnJson(getVpnStatus));

/** POST: turn the VPN on (starts the container). */
export const POST = (request: Request) => handleApiAction(request, vpnAction("enable"), () => vpnJson(enableVpn));

/** DELETE: turn it off; devices and settings are kept. */
export const DELETE = (request: Request) => handleApiAction(request, vpnAction("disable"), () => vpnJson(disableVpn));
