import { type NextRequest, NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import { serverEnv } from "@/lib/server/env";
import {
  FileServiceError,
  listDirectory,
} from "@/lib/server/modules/files/service";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  return handleApiAction(
    request,
    {
      action: "files.list.get",
      level: "debug",
      failure: "Unable to list files",
      failureCode: "internal_error",
      knownErrors: [FileServiceError],
    },
    async () => {
      const searchParams = request.nextUrl.searchParams;
      const filePath = searchParams.get("path") ?? undefined;
      const includeHidden =
        serverEnv.FILES_ALLOW_HIDDEN &&
        searchParams.get("includeHidden") === "true";
      const data = await listDirectory({
        path: filePath,
        includeHidden,
      });

      return NextResponse.json(
        {
          data,
          meta: {
            count: data.entries.length,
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
