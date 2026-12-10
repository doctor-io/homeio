import { requireApiSession } from "@/lib/server/modules/auth/api";
import { createDesktopLink, listDesktopLinks } from "@/lib/server/modules/desktop-links/service";
import { respond } from "./respond";

export const runtime = "nodejs";

/** GET /api/v1/settings/desktop-links → { data: DesktopLink[] } */
export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  return respond("settings.desktop-links.list", listDesktopLinks);
}

/** POST /api/v1/settings/desktop-links { name, url, iconUrl? } → { data: DesktopLink } */
export async function POST(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const body = await request.json().catch(() => ({}));
  return respond("settings.desktop-links.create", () => createDesktopLink(body), 201);
}
