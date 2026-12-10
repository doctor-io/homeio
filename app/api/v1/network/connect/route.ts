import { NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import {
  NetworkServiceError,
  connectNetwork,
} from "@/lib/server/modules/network/service";

export const runtime = "nodejs";

export async function POST(request: Request) {
  return handleApiAction(
    request,
    {
      action: "network.connect.post",
      failure: "Unable to connect Wi-Fi network",
      failureCode: "internal_error",
      knownErrors: [NetworkServiceError],
    },
    async ({ requestId }) => {
      const payload = await request.json();
      const data = await connectNetwork(payload, {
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
