import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import {
  createRequestId,
  logServerAction,
  withServerTiming,
} from "@/lib/server/logging/logger";
import { scheduleSystemReboot } from "@/lib/server/modules/system/power-service";
import { emitPowerAction } from "@/lib/server/modules/system/power-action-events";
import { requireApiSession } from "@/lib/server/modules/auth/api";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const apiSession = await requireApiSession(request, { scope: "system:power" });
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();

  try {
    return await withServerTiming(
      {
        layer: "api",
        action: "system.power.reboot.post",
        requestId,
      },
      async () => {
        const session = apiSession.session;

        logServerAction({
          layer: "api",
          action: "system.power.reboot.post.accepted",
          status: "info",
          requestId,
          message: "Authenticated reboot request accepted",
          meta: {
            userId: session.userId,
            username: session.username,
          },
        });

        await scheduleSystemReboot();
        emitPowerAction("reboot");

        logServerAction({
          layer: "api",
          action: "system.power.reboot.post.scheduled",
          status: "success",
          requestId,
          message: "System reboot command scheduled",
          meta: {
            userId: session.userId,
            username: session.username,
          },
        });

        return NextResponse.json(
          {
            data: {
              action: "reboot",
              accepted: true,
            },
          },
          { status: 202 },
        );
      },
    );
  } catch (error) {
    logServerAction({
      level: "error",
      layer: "api",
      action: "system.power.reboot.post.response",
      status: "error",
      requestId,
      message: "Failed to schedule system reboot",
      error,
    });

    return NextResponse.json(
      {
        error: "Failed to schedule reboot",
      },
      { status: 500 },
    );
  }
}
