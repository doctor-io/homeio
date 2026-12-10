import { NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import {
  NetworkServiceError,
  disconnectNetwork,
} from "@/lib/server/modules/network/service";

export const runtime = "nodejs";

export async function POST(request: Request) {
  return handleApiAction(
    request,
    {
      action: "network.disconnect.post",
      failure: "Unable to disconnect Wi-Fi network",
      failureCode: "internal_error",
      knownErrors: [NetworkServiceError],
    },
    async ({ requestId }) => {
      const payload = await request.json().catch(() => ({}));
      const data = await disconnectNetwork(payload, {
        requestId,
      });

      return NextResponse.json(
        {
          data,
        },
        {
          status: 202,
        },
      );
    },
  );
}
