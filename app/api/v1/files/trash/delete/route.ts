import { NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import { z } from "zod";
import {
  deleteFromTrash,
  TrashServiceError,
} from "@/lib/server/modules/files/trash-service";

export const runtime = "nodejs";

const deleteSchema = z.object({
  path: z.string().trim().min(1),
});

export async function POST(request: Request) {
  return handleApiAction(
    request,
    {
      action: "files.trash.delete.post",
      failure: "Unable to permanently delete item from Trash",
      failureCode: "internal_error",
      knownErrors: [TrashServiceError],
    },
    async () => {
      const payload = await request.json();
      const parsed = deleteSchema.safeParse(payload);
      if (!parsed.success) {
        return NextResponse.json(
          {
            error: "Invalid trash delete payload",
            code: "invalid_path",
          },
          {
            status: 400,
          },
        );
      }

      const data = await deleteFromTrash(parsed.data.path);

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
