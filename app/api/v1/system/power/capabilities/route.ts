import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import {
  createRequestId,
  logServerAction,
  withServerTiming,
} from "@/lib/server/logging/logger";
import { homeioRestartMethod, isSystemdAvailable } from "@/lib/server/modules/system/power-service";
import { requireApiSession } from "@/lib/server/modules/auth/api";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();

  try {
    return await withServerTiming(
      {
        layer: "api",
        action: "system.power.capabilities.get",
        requestId,
      },
      async () => {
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
  } catch (error) {
    logServerAction({
      level: "error",
      layer: "api",
      action: "system.power.capabilities.get.response",
      status: "error",
      requestId,
      message: "Failed to check power capabilities",
      error,
    });

    return NextResponse.json({ error: "Failed to check power capabilities" }, { status: 500 });
  }
}
