import { NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import type { NextRequest } from "next/server";
import { logServerAction } from "@/lib/server/logging/logger";
import { pruneDockerImages } from "@/lib/server/modules/docker/maintenance-service";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  return handleApiAction(
    request,
    {
      action: "docker.prune.images.post",
      failure: "Failed to prune Docker images",
    },
    async ({ session, requestId }) => {
      const result = await pruneDockerImages();

      logServerAction({
        layer: "api",
        action: "docker.prune.images.post.completed",
        status: "success",
        requestId,
        message: "Completed Docker image prune",
        meta: {
          userId: session.userId,
          username: session.username,
        },
      });

      return NextResponse.json({ data: result });
    },
  );
}
