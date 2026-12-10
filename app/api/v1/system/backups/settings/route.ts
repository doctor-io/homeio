import { NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import type { NextRequest } from "next/server";
import { logServerAction } from "@/lib/server/logging/logger";
import { updateSystemBackupSettings } from "@/lib/server/modules/system/backup-service";
import type { SystemBackupSettings } from "@/lib/shared/contracts/system";

export const runtime = "nodejs";

function isBackupSettingsPayload(value: unknown): value is SystemBackupSettings {
  if (!value || typeof value !== "object") return false;
  const payload = value as Partial<SystemBackupSettings>;
  return (
    typeof payload.enabled === "boolean" &&
    typeof payload.frequency === "string" &&
    typeof payload.dayOfWeek === "string" &&
    typeof payload.time === "string" &&
    typeof payload.retentionCount === "number"
  );
}

export async function PUT(request: NextRequest) {
  return handleApiAction(
    request,
    {
      action: "system.backups.settings.put",
      failure: "Failed to update backup settings",
    },
    async ({ session, requestId }) => {
      const body = await request.json().catch(() => null);
      if (!isBackupSettingsPayload(body)) {
        return NextResponse.json({ error: "Invalid backup settings payload" }, { status: 400 });
      }

      try {
        const settings = await updateSystemBackupSettings(body);

        logServerAction({
          layer: "api",
          action: "system.backups.settings.put.updated",
          status: "success",
          requestId,
          message: "Updated backup schedule settings",
          meta: {
            userId: session.userId,
            username: session.username,
            enabled: settings.enabled,
            frequency: settings.frequency,
            dayOfWeek: settings.dayOfWeek,
            time: settings.time,
            retentionCount: settings.retentionCount,
          },
        });

        return NextResponse.json({ data: settings });
      } catch (error) {
        if (error instanceof Error && error.message.toLowerCase().includes("invalid")) {
          return NextResponse.json({ error: error.message }, { status: 400 });
        }
        throw error;
      }
    },
  );
}
