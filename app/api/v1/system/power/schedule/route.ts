import { NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import type { NextRequest } from "next/server";
import { logServerAction } from "@/lib/server/logging/logger";
import {
  getScheduledRebootConfig,
  setScheduledRebootConfig,
  type ScheduledRebootConfig,
} from "@/lib/server/modules/system/power-schedule";

export const runtime = "nodejs";

type SchedulePayload = ScheduledRebootConfig;

function isSchedulePayload(value: unknown): value is SchedulePayload {
  if (!value || typeof value !== "object") return false;

  const payload = value as Partial<SchedulePayload>;
  const validFrequency = payload.frequency === "daily" || payload.frequency === "weekly";
  const validDay = [
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
    "sunday",
  ].includes(String(payload.dayOfWeek));
  const validTime = typeof payload.time === "string" && /^\d{2}:\d{2}$/.test(payload.time);

  return typeof payload.enabled === "boolean" && validFrequency && validDay && validTime;
}

export async function GET(request: NextRequest) {
  return handleApiAction(
    request,
    {
      action: "system.power.schedule.get",
      failure: "Failed to load scheduled reboot configuration",
    },
    async () => {
      const config = await getScheduledRebootConfig();

      return NextResponse.json({ data: config });
    },
  );
}

export async function PUT(request: NextRequest) {
  return handleApiAction(
    request,
    {
      action: "system.power.schedule.put",
      failure: "Failed to save scheduled reboot configuration",
    },
    async ({ session, requestId }) => {
      const body = await request.json().catch(() => null);
      if (!isSchedulePayload(body)) {
        return NextResponse.json({ error: "Invalid scheduled reboot payload" }, { status: 400 });
      }

      await setScheduledRebootConfig(body);

      logServerAction({
        layer: "api",
        action: "system.power.schedule.put.saved",
        status: "success",
        requestId,
        message: "Scheduled reboot updated",
        meta: {
          userId: session.userId,
          username: session.username,
          enabled: body.enabled,
          frequency: body.frequency,
          dayOfWeek: body.dayOfWeek,
          time: body.time,
        },
      });

      return NextResponse.json({ data: body });
    },
  );
}
