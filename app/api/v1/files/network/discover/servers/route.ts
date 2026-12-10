import { NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import {
  discoverServers,
  NetworkStorageError,
  startNetworkStorageWatcher,
} from "@/lib/server/modules/files/network-storage";

export const runtime = "nodejs";

startNetworkStorageWatcher();

export async function GET(request: Request) {
  return handleApiAction(
    request,
    {
      action: "files.network.discover.servers.get",
      failure: "Unable to discover SMB servers",
      failureCode: "internal_error",
      knownErrors: [NetworkStorageError],
    },
    async () => {
      const data = await discoverServers();

      return NextResponse.json(
        {
          data,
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
