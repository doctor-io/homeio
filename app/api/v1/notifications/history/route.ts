import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { listNotificationHistory } from "@/lib/server/modules/notifications/service";
import type { NotificationsListResponse } from "@/lib/shared/contracts/notifications";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const auth = await requireApiSession(request);
  if (auth.response) return auth.response;
  const data: NotificationsListResponse = { notifications: await listNotificationHistory() };
  return NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
}
