import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import {
  createRequestId,
  logServerAction,
  withServerTiming,
} from "@/lib/server/logging/logger";
import { pruneDockerBuildCache } from "@/lib/server/modules/docker/maintenance-service";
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
        action: "docker.prune.build-cache.post",
        requestId,
      },
      async () => {
        const session = apiSession.session;

        const result = await pruneDockerBuildCache();

        logServerAction({
          layer: "api",
          action: "docker.prune.build-cache.post.completed",
          status: "success",
          requestId,
          message: "Completed Docker build cache prune",
          meta: {
            userId: session.userId,
            username: session.username,
          },
        });

        return NextResponse.json({ data: result });
      },
    );
  } catch (error) {
    logServerAction({
      level: "error",
      layer: "api",
      action: "docker.prune.build-cache.post.response",
      status: "error",
      requestId,
      message: "Failed to clear the Docker build cache",
      error,
    });

    return NextResponse.json({ error: "Failed to clear the Docker build cache" }, { status: 500 });
  }
}
