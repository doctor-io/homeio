import { NextResponse } from "next/server";
import { createRequestId, logServerAction } from "@/lib/server/logging/logger";
import { requireApiSession } from "@/lib/server/modules/auth/api";
import { listInstalledApps } from "@/lib/server/modules/apps/service";
import { detectLogLevel, readDockerContainerLogs } from "@/lib/server/modules/docker/logs";

export const runtime = "nodejs";

type Context = { params: Promise<{ appId: string }> };

const MAX_LINES = 500;

/**
 * GET /api/v1/apps/[appId]/logs?tail=50
 *
 * The last lines of an app's container, read once. The phone app cannot hold
 * the SSE stream open (native HTTP answers whole responses only).
 */
export async function GET(request: Request, context: Context) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;

  const requestId = createRequestId();
  const { appId } = await context.params;
  const tail = Math.min(MAX_LINES, Math.max(1, Number(new URL(request.url).searchParams.get("tail")) || 50));

  try {
    const app = (await listInstalledApps()).find((candidate) => candidate.id === appId);
    if (!app?.containerName) {
      return NextResponse.json({ error: "App not found", code: "not_found" }, { status: 404 });
    }
    const lines = await readDockerContainerLogs(app.containerName, tail);
    return NextResponse.json({
      data: lines.map((line) => ({ ...line, level: detectLogLevel(line.message) })),
    });
  } catch (error) {
    logServerAction({
      level: "error",
      layer: "api",
      action: "apps.logs.get",
      status: "error",
      requestId,
      meta: { appId },
      error,
    });
    return NextResponse.json({ error: "Could not read the logs", code: "logs_failed" }, { status: 500 });
  }
}
