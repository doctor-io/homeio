import { handleApiAction } from "@/lib/server/http/api-route";
import { readBody, vpnAction, vpnJson } from "@/lib/server/modules/vpn/route-helpers";
import { deleteVpnPeer, updateVpnPeer } from "@/lib/server/modules/vpn/service";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

/** PATCH /api/v1/vpn/peers/:id: {name?, disabled?, tunnel?}. */
export const PATCH = (request: Request, context: Context) =>
  handleApiAction(request, vpnAction("peers.update"), () =>
    vpnJson(async () => {
      const { id } = await context.params;
      const body = await readBody(request);
      return updateVpnPeer(id, { name: body.name, disabled: body.disabled, tunnel: body.tunnel });
    }),
  );

export const DELETE = (request: Request, context: Context) =>
  handleApiAction(request, vpnAction("peers.delete"), () => vpnJson(async () => deleteVpnPeer((await context.params).id)));
