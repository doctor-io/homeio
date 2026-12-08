import { NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import { getStoreAppDetail } from "@/lib/server/modules/store/service";

export const runtime = "nodejs";

type Context = {
  params: Promise<{
    appId: string;
  }>;
};

export async function GET(request: Request, context: Context) {
  const { appId } = await context.params;

  return handleApiAction(
    request,
    {
      action: "store.apps.detail.get",
      level: "debug",
      failure: "Unable to load store app detail",
      meta: {
      appId,
    },
    },
    async () => {
      const detail = await getStoreAppDetail(appId);
      if (!detail) {
        return NextResponse.json(
          {
            error: "App not found",
          },
          { status: 404 },
        );
      }

      return NextResponse.json(
        {
          data: detail,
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
