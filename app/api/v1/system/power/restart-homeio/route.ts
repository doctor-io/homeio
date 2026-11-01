import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import {
  createRequestId,
  logServerAction,
  withServerTiming,
} from "@/lib/server/logging/logger";
import { restartHomeio } from "@/lib/server/modules/system/power-service";
import { emitPowerAction } from "@/lib/server/modules/system/power-action-events";
import { requireApiSession } from "@/lib/server/modules/auth/api";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();

  try {
    return await withServerTiming(
      {
        layer: "api",
        action: "system.power.restart-homeio.post",
        requestId,
      },
      async () => {
        const session = apiSession.session;

        logServerAction({
          layer: "api",
          action: "system.power.restart-homeio.post.accepted",
          status: "info",
          requestId,
          message: "Authenticated Homeio restart accepted",
          meta: {
            userId: session.userId,
            username: session.username,
          },
        });

        await restartHomeio();
        emitPowerAction("restart");

        logServerAction({
          layer: "api",
          action: "system.power.restart-homeio.post.scheduled",
          status: "success",
          requestId,
          message: "Homeio restart scheduled",
          meta: {
            userId: session.userId,
            username: session.username,
          },
        });

        return NextResponse.json(
          {
            data: {
              action: "restart",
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
      action: "system.power.restart-homeio.post.response",
      status: "error",
      requestId,
      message: "Failed to restart Homeio",
      error,
    });

    return NextResponse.json(
      {
        error: "Failed to restart Homeio",
      },
      { status: 500 },
    );
  }
}
