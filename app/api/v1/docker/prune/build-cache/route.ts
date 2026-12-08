import { NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import type { NextRequest } from "next/server";
import { logServerAction } from "@/lib/server/logging/logger";
import { pruneDockerBuildCache } from "@/lib/server/modules/docker/maintenance-service";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  return handleApiAction(
    request,
    {
      action: "docker.prune.build-cache.post",
      failure: "Failed to clear the Docker build cache",
    },
    async ({ session, requestId }) => {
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
}
