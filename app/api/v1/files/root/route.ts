import { NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import { getFilesRootInfo } from "@/lib/server/modules/files/path-resolver";

export const runtime = "nodejs";

export async function GET(request: Request) {
  return handleApiAction(
    request,
    {
      action: "files.root.get",
      level: "debug",
      failure: "Unable to read files root info",
      failureCode: "internal_error",
    },
    async () => {
      const data = await getFilesRootInfo();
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
