import { NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import { z } from "zod";
import {
  restoreFromTrash,
  TrashServiceError,
} from "@/lib/server/modules/files/trash-service";

export const runtime = "nodejs";

const restoreSchema = z.object({
  path: z.string().trim().min(1),
  collision: z.enum(["keep-both", "replace", "fail"]).optional(),
});

export async function POST(request: Request) {
  return handleApiAction(
    request,
    {
      action: "files.trash.restore.post",
      failure: "Unable to restore item from Trash",
      failureCode: "internal_error",
      knownErrors: [TrashServiceError],
    },
    async () => {
      const payload = await request.json();
      const parsed = restoreSchema.safeParse(payload);
      if (!parsed.success) {
        return NextResponse.json(
          {
            error: "Invalid trash restore payload",
            code: "invalid_path",
          },
          {
            status: 400,
          },
        );
      }

      const data = await restoreFromTrash(parsed.data.path, parsed.data.collision);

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
