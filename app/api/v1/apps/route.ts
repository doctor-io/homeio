import { NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import { listInstalledApps } from "@/lib/server/modules/apps/service";

export const runtime = "nodejs";

export async function GET(request: Request) {
  return handleApiAction(
    request,
    {
      action: "apps.list.get",
      failure: "Unable to load apps",
    },
    async () => {
      const apps = await listInstalledApps();

      return NextResponse.json({
        data: apps,
        meta: {
          count: apps.length,
        },
      });
    },
  );
}
