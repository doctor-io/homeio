import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireElevatedSession } from "@/lib/server/modules/auth/api";
import { restoreFromSource } from "@/lib/server/modules/onboarding/restore";
import { emitPowerAction } from "@/lib/server/modules/system/power-action-events";

export const runtime = "nodejs";

const restoreSchema = z.discriminatedUnion("source", [
  z.object({ source: z.literal("server"), backupId: z.string().min(1) }),
  z.object({ source: z.literal("usb"), driveId: z.string().min(1), backupId: z.string().min(1) }),
]);

/** POST — restore a backup from this server or a USB disk, behind the password. The server restarts. */
export async function POST(request: NextRequest) {
  const apiSession = await requireElevatedSession(request);
  if (apiSession.response) return apiSession.response;
  const parsed = restoreSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Pick a backup to restore" }, { status: 400 });
  try {
    const accepted = await restoreFromSource(parsed.data);
    emitPowerAction("restore");
    return NextResponse.json({ data: accepted }, { status: 202 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "The restore couldn’t start" }, { status: 409 });
  }
}
