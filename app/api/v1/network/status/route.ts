import { NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import {
  NetworkServiceError,
  getNetworkStatus,
} from "@/lib/server/modules/network/service";

export const runtime = "nodejs";

export async function GET(request: Request) {
  return handleApiAction(
    request,
    {
      action: "network.status.get",
      level: "debug",
      failure: "Unable to load network status",
      failureCode: "internal_error",
      knownErrors: [NetworkServiceError],
    },
    async ({ requestId }) => {
      const result = await getNetworkStatus({
        requestId,
      });

      return NextResponse.json(
        {
          data: result.data,
          meta: {
            source: result.source,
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
