import { NextResponse } from "next/server";
import { z } from "zod";
import { SetupClosedError, startSetupRestore } from "@/lib/server/modules/onboarding/restore";

export const runtime = "nodejs";

const restoreSchema = z.discriminatedUnion("source", [
  z.object({ source: z.literal("server"), backupId: z.string().min(1) }),
  z.object({ source: z.literal("usb"), driveId: z.string().min(1), backupId: z.string().min(1) }),
]);

/** Before the first account: restore Homeio from a backup. The server restarts. */
export async function POST(request: Request) {
  const parsed = restoreSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Pick a backup to restore" }, { status: 400 });
  try {
    const started = await startSetupRestore(parsed.data);
    return NextResponse.json({ data: { restoreId: started.restoreId } }, { status: 202 });
  } catch (error) {
    const status = error instanceof SetupClosedError ? 403 : 409;
    return NextResponse.json({ error: error instanceof Error ? error.message : "The restore couldn’t start" }, { status });
  }
}
