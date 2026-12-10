import { requireApiSession } from "@/lib/server/modules/auth/api";
import { removeDesktopLink, updateDesktopLink } from "@/lib/server/modules/desktop-links/service";
import { respond } from "../respond";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

/** PUT /api/v1/settings/desktop-links/:id { name, url, iconUrl? } → { data: DesktopLink } */
export async function PUT(request: Request, context: Context) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const { id } = await context.params;
  const body = await request.json().catch(() => ({}));
  return respond("settings.desktop-links.update", () => updateDesktopLink(id, body));
}

/** DELETE /api/v1/settings/desktop-links/:id → { data: { id } } */
export async function DELETE(request: Request, context: Context) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const { id } = await context.params;
  return respond("settings.desktop-links.remove", async () => {
    await removeDesktopLink(id);
    return { id };
  });
}
