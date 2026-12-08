import { NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import type { NextRequest } from "next/server";
import { logServerAction } from "@/lib/server/logging/logger";
import { homeioRestartMethod, isSystemdAvailable } from "@/lib/server/modules/system/power-service";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  return handleApiAction(
    request,
    {
      action: "system.power.capabilities.get",
      failure: "Failed to check power capabilities",
    },
    async ({ requestId }) => {
      const [systemd, restartMethod] = await Promise.all([isSystemdAvailable(), homeioRestartMethod()]);

      logServerAction({
        layer: "api",
        action: "system.power.capabilities.get.response",
        status: "success",
        requestId,
        meta: { systemd: String(systemd) },
      });

      return NextResponse.json({
        data: {
          reboot: systemd,
          restartHomeio: restartMethod !== null,
          shutdown: systemd,
          factoryReset: systemd,
          scheduledReboot: systemd,
        },
      });
    },
  );
}
