import { type NextRequest, NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import { getStoreCatalogView } from "@/lib/server/modules/store/service";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  return handleApiAction(
    request,
    {
      action: "store.apps.list.get",
      level: "debug",
      failure: "Unable to load store apps",
    },
    async () => {
      const searchParams = request.nextUrl.searchParams;
      const category = searchParams.get("category") ?? undefined;
      const search = searchParams.get("search") ?? undefined;
      const installedOnly = searchParams.get("installedOnly") === "true";
      const updatesOnly = searchParams.get("updatesOnly") === "true";

      const catalog = await getStoreCatalogView({
        category,
        search,
        installedOnly,
        updatesOnly,
      });

      return NextResponse.json(
        {
          data: catalog.apps,
          meta: {
            count: catalog.apps.length,
            categories: catalog.categories,
            featuredAppIds: catalog.featuredAppIds,
            recommendedAppIds: catalog.recommendedAppIds,
            sourcePath: catalog.sourcePath,
            sources: catalog.sources,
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
