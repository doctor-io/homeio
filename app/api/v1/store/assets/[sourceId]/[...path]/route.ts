import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { readStoreAsset } from "@/lib/server/modules/store/catalog";

export const runtime = "nodejs";

type RouteContext = {
  params: Promise<{ sourceId: string; path: string[] }>;
};

/**
 * GET /api/v1/store/assets/:sourceId/Apps/:appId/icon.svg
 *
 * Icons and screenshots of a store source, read from its local copy so the
 * store still looks right offline. Only that fixed layout is served.
 */
export async function GET(request: Request, context: RouteContext) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;

  const { sourceId, path } = await context.params;
  const asset = await readStoreAsset(sourceId, path.join("/"));
  if (!asset) {
    return NextResponse.json({ error: "Asset not found" }, { status: 404 });
  }

  return new NextResponse(new Uint8Array(asset.bytes), {
    headers: {
      "Content-Type": asset.contentType,
      // A third-party SVG opened on its own must not be able to run script.
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; sandbox",
      "Cache-Control": "private, max-age=3600",
    },
  });
}
