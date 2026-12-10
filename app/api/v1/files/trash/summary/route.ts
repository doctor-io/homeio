import { NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import {
  getTrashSummary,
  TrashServiceError,
} from "@/lib/server/modules/files/trash-service";

export const runtime = "nodejs";

export async function GET(request: Request) {
  return handleApiAction(
    request,
    {
      action: "files.trash.summary.get",
      failure: "Unable to read Trash",
      failureCode: "internal_error",
      knownErrors: [TrashServiceError],
    },
    async () => {
      const data = await getTrashSummary();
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

