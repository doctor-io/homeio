import { NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import type { NextRequest } from "next/server";
import { logServerAction } from "@/lib/server/logging/logger";
import {
  getSystemPreferences,
  updateSystemPreferences,
} from "@/lib/server/modules/system/preferences-service";
import type { SystemPreferences } from "@/lib/shared/contracts/system";

export const runtime = "nodejs";

function isSystemPreferencesPayload(value: unknown): value is SystemPreferences {
  if (!value || typeof value !== "object") return false;
  const payload = value as Partial<SystemPreferences>;
  return typeof payload.hostname === "string" && typeof payload.timezone === "string";
}

export async function GET(request: NextRequest) {
  return handleApiAction(
    request,
    {
      action: "system.preferences.get",
      failure: "Failed to load system preferences",
    },
    async ({ session, requestId }) => {
      const preferences = await getSystemPreferences();

      logServerAction({
        layer: "api",
        action: "system.preferences.get.read",
        status: "success",
        requestId,
        message: "Loaded system preferences",
        meta: {
          userId: session.userId,
          username: session.username,
          hostname: preferences.hostname,
          timezone: preferences.timezone,
        },
      });

      return NextResponse.json({ data: preferences });
    },
  );
}

export async function PUT(request: NextRequest) {
  return handleApiAction(
    request,
    {
      action: "system.preferences.put",
      failure: "Failed to update system preferences",
    },
    async ({ session, requestId }) => {
      const body = await request.json().catch(() => null);
      if (!isSystemPreferencesPayload(body)) {
        return NextResponse.json({ error: "Invalid system preferences payload" }, { status: 400 });
      }

      try {
        const preferences = await updateSystemPreferences(body);

        logServerAction({
          layer: "api",
          action: "system.preferences.put.updated",
          status: "success",
          requestId,
          message: "Updated system preferences",
          meta: {
            userId: session.userId,
            username: session.username,
            hostname: preferences.hostname,
            timezone: preferences.timezone,
          },
        });

        return NextResponse.json({ data: preferences });
      } catch (error) {
        if (error instanceof Error && error.message.toLowerCase().includes("invalid")) {
          return NextResponse.json({ error: error.message }, { status: 400 });
        }
        throw error;
      }
    },
  );
}
