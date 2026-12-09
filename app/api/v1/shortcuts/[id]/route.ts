import { NextResponse } from "next/server";
import {
  createRequestId,
  logServerAction,
  withServerTiming,
} from "@/lib/server/logging/logger";
import {
  deleteDesktopShortcut,
  updateDesktopShortcut,
} from "@/lib/server/modules/apps/shortcuts-repository";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { desktopShortcutInputSchema } from "@/lib/shared/shortcut-input";

export const runtime = "nodejs";

type Context = {
  params: Promise<{ id: string }>;
};

const ID_PATTERN = /^[a-zA-Z0-9-]{1,64}$/;

function notFound() {
  return NextResponse.json(
    { error: "Shortcut not found", code: "shortcut_not_found" },
    { status: 404 },
  );
}

/**
 * PUT /api/v1/shortcuts/:id
 *
 * Replace a shortcut's name, target and icon.
 * Response shape: { data: DesktopShortcut }
 */
export async function PUT(request: Request, context: Context) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();
  const { id } = await context.params;
  if (!ID_PATTERN.test(id)) return notFound();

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
      { layer: "api", action: "shortcuts.update.put", requestId, meta: { id } },
      async () => {
        const data = await updateDesktopShortcut(id, parsed.data);
        return data ? NextResponse.json({ data }) : notFound();
      },
    );
  } catch (error) {
    logServerAction({
      level: "error",
      layer: "api",
      action: "shortcuts.update.put.response",
      status: "error",
      requestId,
      message: "Failed to save shortcut",
      error,
      meta: { id },
    });
    return NextResponse.json(
      { error: "Failed to save shortcut", code: "internal_error" },
      { status: 500 },
    );
  }
}

/**
 * DELETE /api/v1/shortcuts/:id
 *
 * Remove a shortcut from the desktop. Nothing else is touched.
 */
export async function DELETE(request: Request, context: Context) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();
  const { id } = await context.params;
  if (!ID_PATTERN.test(id)) return notFound();

  try {
    return await withServerTiming(
      { layer: "api", action: "shortcuts.delete", requestId, meta: { id } },
      async () => ((await deleteDesktopShortcut(id))
        ? new NextResponse(null, { status: 204 })
        : notFound()),
    );
  } catch (error) {
    logServerAction({
      level: "error",
      layer: "api",
      action: "shortcuts.delete.response",
      status: "error",
      requestId,
      message: "Failed to remove shortcut",
      error,
      meta: { id },
    });
    return NextResponse.json(
      { error: "Failed to remove shortcut", code: "internal_error" },
      { status: 500 },
    );
  }
}
