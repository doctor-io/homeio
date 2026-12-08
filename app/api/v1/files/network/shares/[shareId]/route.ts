import { NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import {
  NetworkStorageError,
  removeShare,
  startNetworkStorageWatcher,
} from "@/lib/server/modules/files/network-storage";

export const runtime = "nodejs";

type Context = {
  params: Promise<{
    shareId: string;
  }>;
};

startNetworkStorageWatcher();

export async function DELETE(request: Request, context: Context) {
  const { shareId } = await context.params;

  return handleApiAction(
    request,
    {
      action: "files.network.shares.delete",
      failure: "Unable to remove network share",
      failureCode: "internal_error",
      meta: {
      shareId,
    },
      knownErrors: [NetworkStorageError],
    },
    async () => {
      const data = await removeShare(shareId);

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
