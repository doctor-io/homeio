import { contentDisposition } from "@/lib/server/http/content-disposition";
import { handleApiAction } from "@/lib/server/http/api-route";
import { vpnAction, vpnJson } from "@/lib/server/modules/vpn/route-helpers";
import { vpnPeerConfig } from "@/lib/server/modules/vpn/service";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

/** GET /api/v1/vpn/peers/:id/config: the device's .conf, its private key included. Never cached. */
export const GET = (request: Request, context: Context) =>
  handleApiAction(request, vpnAction("peers.config"), () =>
    vpnJson(async () => {
      const { name, conf } = await vpnPeerConfig((await context.params).id);
      // WireGuard apps name the tunnel after the file: 15 characters at most.
      const file = `${name.replace(/[^\w.-]+/g, "-").slice(0, 15) || "homeio"}.conf`;
      return new Response(conf, {
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Content-Disposition": contentDisposition(file, "attachment"),
          "Cache-Control": "no-store",
        },
      });
    }),
  );
