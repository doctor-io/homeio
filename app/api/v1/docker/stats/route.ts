import { NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import { getAllContainersStats } from "@/lib/server/modules/docker/stats";

export const runtime = "nodejs";

/**
 * GET /api/v1/docker/stats
 *
 * Returns current stats for all Docker containers (CPU, memory, network, I/O).
 * Response shape: { data: { containers: ContainerStats[]; daemonAvailable: boolean } }
 */
export async function GET(request: Request) {
  return handleApiAction(
    request,
    {
      action: "docker.stats.get",
      failure: "Failed to get Docker stats",
      failureCode: "internal_error",
    },
    async () => {
      const result = await getAllContainersStats();

      return NextResponse.json({
        data: result,
      });
    },
  );
}
