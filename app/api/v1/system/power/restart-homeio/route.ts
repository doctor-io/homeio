import { NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import type { NextRequest } from "next/server";
import { logServerAction } from "@/lib/server/logging/logger";
import { restartHomeio } from "@/lib/server/modules/system/power-service";
import { emitPowerAction } from "@/lib/server/modules/system/power-action-events";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  return handleApiAction(
    request,
    {
      action: "system.power.restart-homeio.post",
      failure: "Failed to restart Homeio",
    },
    async ({ session, requestId }) => {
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
}
