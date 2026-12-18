import { NextResponse } from "next/server";
import { z } from "zod";
import { handleApiAction } from "@/lib/server/http/api-route";
import { FavoritesError, listFavorites, saveFavorites } from "@/lib/server/modules/files/favorites";

export const runtime = "nodejs";

const putSchema = z.object({ paths: z.array(z.string().trim().min(1)).max(100) });

const noStore = { headers: { "Cache-Control": "no-store" } };

export async function GET(request: Request) {
  return handleApiAction(
    request,
    { action: "files.favorites.get", level: "debug", failure: "Failed to read Favorites" },
    async ({ session }) => NextResponse.json({ data: { paths: await listFavorites(session.userId) } }, noStore),
  );
}

/** The whole ordered list: adding, removing and reordering all send it. */
export async function PUT(request: Request) {
  return handleApiAction(
    request,
    { action: "files.favorites.put", failure: "Failed to save Favorites", knownErrors: [FavoritesError] },
    async ({ session }) => {
      const parsed = putSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) {
        return NextResponse.json({ error: "Send the list of folders as paths", code: "invalid_request" }, { status: 400 });
      }
      return NextResponse.json({ data: { paths: await saveFavorites(session.userId, parsed.data.paths) } }, noStore);
    },
  );
}
