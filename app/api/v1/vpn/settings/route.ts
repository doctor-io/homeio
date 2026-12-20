import { handleApiAction } from "@/lib/server/http/api-route";
import { readBody, vpnAction, vpnJson } from "@/lib/server/modules/vpn/route-helpers";
import { saveVpnSettings } from "@/lib/server/modules/vpn/service";
import type { VpnSettings } from "@/lib/shared/contracts/vpn";

export const runtime = "nodejs";

const FIELDS = ["port", "endpoint", "subnet", "suffix", "upstream", "peerToPeer"] as const;

/** PUT /api/v1/vpn/settings: {port?, endpoint?, subnet?, suffix?, upstream?, peerToPeer?}. */
export const PUT = (request: Request) =>
  handleApiAction(request, vpnAction("settings"), () =>
    vpnJson(async () => {
      const body = await readBody(request);
      const input = Object.fromEntries(FIELDS.filter((k) => body[k] !== undefined).map((k) => [k, body[k]]));
      return saveVpnSettings(input as VpnSettings);
    }),
  );
