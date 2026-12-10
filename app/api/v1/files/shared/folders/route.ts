import { NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import { z } from "zod";
import {
  addLocalFolderShare,
  listLocalFolderShares,
  LocalSharingError,
} from "@/lib/server/modules/files/local-sharing";

export const runtime = "nodejs";

const createLocalShareSchema = z.object({
  path: z.string().trim().min(1),
  name: z.string().trim().min(1).optional(),
});

export async function GET(request: Request) {
  return handleApiAction(
    request,
    {
      action: "files.shared.folders.get",
      level: "debug",
      failure: "Unable to load shared folders",
      failureCode: "internal_error",
      knownErrors: [LocalSharingError],
    },
    async () => {
      const data = await listLocalFolderShares();

      return NextResponse.json(
        {
          data,
          meta: {
            count: data.length,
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

export async function POST(request: Request) {
  return handleApiAction(
    request,
    {
      action: "files.shared.folders.post",
      failure: "Unable to share folder",
      failureCode: "internal_error",
      knownErrors: [LocalSharingError],
    },
    async () => {
      const payload = await request.json();
      const parsed = createLocalShareSchema.safeParse(payload);
      if (!parsed.success) {
        return NextResponse.json(
          {
            error: "Invalid shared folder payload",
            code: "invalid_path",
          },
          {
            status: 400,
          },
        );
      }

      const data = await addLocalFolderShare(parsed.data);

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
