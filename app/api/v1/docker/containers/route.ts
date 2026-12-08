import { NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import { listUnmanagedContainers } from "@/lib/server/modules/docker/unmanaged-containers";

export const runtime = "nodejs";

/**
 * GET /api/v1/docker/containers
 *
 * Containers running on this host that Homeio did not deploy.
 * Response shape: { data: UnmanagedContainer[] }
 */
export async function GET(request: Request) {
  return handleApiAction(
    request,
    {
      action: "docker.containers.list.get",
      failure: "Failed to list Docker containers",
      failureCode: "internal_error",
    },
    async () => {
      const containers = await listUnmanagedContainers();

      return NextResponse.json(
        { data: containers },
        { headers: { "Cache-Control": "no-store" } },
      );
    },
  );
}
