import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { listSignedInDevices } from "@/lib/server/modules/auth/devices";
import { findPasswordChangedAt } from "@/lib/server/modules/auth/repository";
import { getClientIp } from "@/lib/server/modules/auth/rate-limit";
import type { AccountOverview } from "@/lib/shared/contracts/auth";

export const runtime = "nodejs";

/** GET /api/v1/auth/account — signed-in devices and when the password last changed. */
export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const { userId, sessionId } = apiSession.session;
  const [devices, passwordChangedAt] = await Promise.all([
    listSignedInDevices(userId, sessionId),
    findPasswordChangedAt(userId),
  ]);
  // This browser's row may not have recorded its device yet: the request says it.
  const ip = getClientIp(request);
  const data: AccountOverview = {
    devices: devices.map((device) =>
      device.current
        ? { ...device, userAgent: device.userAgent ?? request.headers.get("user-agent"), ip: device.ip ?? (ip === "unknown" ? null : ip) }
        : device,
    ),
    passwordChangedAt: passwordChangedAt?.toISOString() ?? null,
  };
  return NextResponse.json({ data }, { headers: { "Cache-Control": "no-store" } });
}
