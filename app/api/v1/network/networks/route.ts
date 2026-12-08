import { NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import {
  NetworkServiceError,
  getWifiNetworks,
} from "@/lib/server/modules/network/service";

export const runtime = "nodejs";

export async function GET(request: Request) {
  return handleApiAction(
    request,
    {
      action: "network.networks.get",
      level: "debug",
      failure: "Unable to load Wi-Fi networks",
      failureCode: "internal_error",
      knownErrors: [NetworkServiceError],
    },
    async ({ requestId }) => {
      const result = await getWifiNetworks({
        requestId,
      });

      return NextResponse.json(
        {
          data: result.data,
          meta: {
            source: result.source,
            count: result.data.length,
          },
        },
        {
          headers: {
            "Cache-Control": "no-store",
          },
        },
      );
    },
  );
}
