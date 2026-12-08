import { NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import {
  emptyTrash,
  TrashServiceError,
} from "@/lib/server/modules/files/trash-service";

export const runtime = "nodejs";

export async function POST(request: Request) {
  return handleApiAction(
    request,
    {
      action: "files.trash.empty.post",
      failure: "Unable to empty Trash",
      failureCode: "internal_error",
      knownErrors: [TrashServiceError],
    },
    async () => {
      const data = await emptyTrash();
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

