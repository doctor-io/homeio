import { NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import type { NextRequest } from "next/server";
import { logServerAction } from "@/lib/server/logging/logger";
import { pruneDockerVolumes } from "@/lib/server/modules/docker/maintenance-service";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  return handleApiAction(
    request,
    {
      action: "docker.prune.volumes.post",
      failure: "Failed to prune Docker volumes",
    },
    async ({ session, requestId }) => {
      const result = await pruneDockerVolumes();

      logServerAction({
        layer: "api",
        action: "docker.prune.volumes.post.completed",
        status: "success",
        requestId,
        message: "Completed Docker volume prune",
        meta: {
          userId: session.userId,
          username: session.username,
        },
      });

      return NextResponse.json({ data: result });
    },
  );
}
