import { handleApiAction } from "@/lib/server/http/api-route";
import { readBody, vpnAction, vpnJson } from "@/lib/server/modules/vpn/route-helpers";
import { addVpnPeer } from "@/lib/server/modules/vpn/service";

export const runtime = "nodejs";

/** POST /api/v1/vpn/peers: {name, tunnel: "split" | "full"} → the new device (no key). */
export const POST = (request: Request) =>
  handleApiAction(request, vpnAction("peers.add"), () =>
    vpnJson(async () => {
      const body = await readBody(request);
      return addVpnPeer({ name: body.name, tunnel: body.tunnel });
    }),
  );
