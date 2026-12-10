import { NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import {
  LocalSharingError,
  removeLocalFolderShare,
} from "@/lib/server/modules/files/local-sharing";

export const runtime = "nodejs";

type Context = {
  params: Promise<{
    shareId: string;
  }>;
};

export async function DELETE(request: Request, context: Context) {
  const { shareId } = await context.params;

  return handleApiAction(
    request,
    {
      action: "files.shared.folders.delete",
      failure: "Unable to unshare folder",
      failureCode: "internal_error",
      meta: {
      shareId,
    },
      knownErrors: [LocalSharingError],
    },
    async () => {
      const data = await removeLocalFolderShare(shareId);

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
