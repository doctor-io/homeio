import { NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import {
  NetworkStorageError,
  startNetworkStorageWatcher,
  unmountShare,
} from "@/lib/server/modules/files/network-storage";

export const runtime = "nodejs";

type Context = {
  params: Promise<{
    shareId: string;
  }>;
};

startNetworkStorageWatcher();

export async function POST(request: Request, context: Context) {
  const { shareId } = await context.params;

  return handleApiAction(
    request,
    {
      action: "files.network.unmount.post",
      failure: "Unable to unmount network share",
      failureCode: "internal_error",
      meta: {
      shareId,
    },
      knownErrors: [NetworkStorageError],
    },
    async () => {
      const data = await unmountShare(shareId);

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
