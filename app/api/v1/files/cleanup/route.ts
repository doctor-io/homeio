import { NextResponse } from "next/server";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { createRequestId, logServerAction, withServerTiming } from "@/lib/server/logging/logger";
import { getCleanupSummary, runCleanup } from "@/lib/server/modules/files/cleanup-service";
import type { CleanupRequest } from "@/lib/shared/contracts/files";

export const runtime = "nodejs";

/** What "Free up space" can offer right now. */
export async function GET(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();
  try {
    const data = await withServerTiming({ layer: "api", action: "files.cleanup.get", requestId }, getCleanupSummary);
    return NextResponse.json({ data }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    logServerAction({ level: "error", layer: "api", action: "files.cleanup.get", status: "error", requestId, error, message: "Failed to measure what can be freed" });
    return NextResponse.json({ error: "Couldn’t measure what can be freed." }, { status: 500 });
  }
}

/** Removes what was ticked: only these three, never a file by name. */
export async function POST(request: Request) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const ticked: CleanupRequest = {
    trash: body?.trash === true,
    oldDownloads: body?.oldDownloads === true,
    unusedImages: body?.unusedImages === true,
  };
  if (!ticked.trash && !ticked.oldDownloads && !ticked.unusedImages) {
    return NextResponse.json({ error: "Tick at least one thing to remove." }, { status: 400 });
  }
  try {
    const data = await withServerTiming({ layer: "api", action: "files.cleanup.post", requestId }, () => runCleanup(ticked));
    return NextResponse.json({ data });
  } catch (error) {
    logServerAction({ level: "error", layer: "api", action: "files.cleanup.post", status: "error", requestId, error, message: "Failed to free up space" });
    return NextResponse.json({ error: error instanceof Error ? error.message : "Couldn’t free up space." }, { status: 500 });
  }
}
