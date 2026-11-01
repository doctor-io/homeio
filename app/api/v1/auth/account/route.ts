import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/server/db/drizzle";
import { users } from "@/lib/server/db/schema";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { listSignedInDevices } from "@/lib/server/modules/auth/devices";
import { getClientIp } from "@/lib/server/modules/auth/rate-limit";
import type { AccountOverview } from "@/lib/shared/contracts/auth";

export const runtime = "nodejs";

/** GET /api/v1/auth/account — signed-in devices and when the password last changed. */
export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const { userId, sessionId } = apiSession.session;
  const [devices, [user]] = await Promise.all([
    listSignedInDevices(userId, sessionId),
    db.select({ passwordChangedAt: users.passwordChangedAt }).from(users).where(eq(users.id, userId)),
  ]);
  // This browser's row may not have recorded its device yet: the request says it.
  const ip = getClientIp(request);
  const data: AccountOverview = {
    devices: devices.map((device) =>
      device.current
        ? { ...device, userAgent: device.userAgent ?? request.headers.get("user-agent"), ip: device.ip ?? (ip === "unknown" ? null : ip) }
        : device,
    ),
    passwordChangedAt: user?.passwordChangedAt?.toISOString() ?? null,
  };
  return NextResponse.json({ data }, { headers: { "Cache-Control": "no-store" } });
}
