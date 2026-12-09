import { NextResponse } from "next/server";
import {
  createRequestId,
  logServerAction,
  withServerTiming,
} from "@/lib/server/logging/logger";
import {
  createDesktopShortcut,
  listDesktopShortcuts,
} from "@/lib/server/modules/apps/shortcuts-repository";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { desktopShortcutInputSchema } from "@/lib/shared/shortcut-input";

export const runtime = "nodejs";

/**
 * GET /api/v1/shortcuts
 *
 * The desktop shortcuts: tiles that open a URL or a port, with no container.
 * Response shape: { data: DesktopShortcut[] }
 */
export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();

  return withServerTiming(
    { layer: "api", action: "shortcuts.list.get", requestId },
    async () => {
      try {
        return NextResponse.json({ data: await listDesktopShortcuts() });
      } catch (error) {
        logServerAction({
          level: "warn",
          layer: "api",
          action: "shortcuts.list.get",
          requestId,
          status: "error",
          message: "Could not read desktop shortcuts",
          error,
        });
        return NextResponse.json(
          { error: "Could not read desktop shortcuts" },
          { status: 500 },
        );
      }
    },
  );
}

/**
 * POST /api/v1/shortcuts
 *
 * Add a shortcut. Body: { name, url } or { name, port }, and an optional iconUrl.
 * Response shape: { data: DesktopShortcut }
 */
export async function POST(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();

  try {
    const parsed = desktopShortcutInputSchema.safeParse(
      await request.json().catch(() => null),
    );
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid shortcut",
          code: "invalid_shortcut",
        },
        { status: 400 },
      );
    }

    return await withServerTiming(
      { layer: "api", action: "shortcuts.create.post", requestId },
      async () => {
        const data = await createDesktopShortcut(parsed.data);
        return NextResponse.json({ data }, { status: 201 });
      },
    );
  } catch (error) {
    logServerAction({
      level: "error",
      layer: "api",
      action: "shortcuts.create.post.response",
      status: "error",
      requestId,
      message: "Failed to add shortcut",
      error,
    });
    return NextResponse.json(
      { error: "Failed to add shortcut", code: "internal_error" },
      { status: 500 },
    );
  }
}
