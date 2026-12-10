import { NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import { ContainerActionError } from "@/lib/server/modules/docker/unmanaged-containers";
import { getUnmanagedContainerDetails } from "@/lib/server/modules/docker/unmanaged-container-details";

export const runtime = "nodejs";

type Context = { params: Promise<{ name: string }> };

/**
 * GET /api/v1/docker/containers/:name
 *
 * How a container Homeio did not deploy runs: image, ports, data, settings.
 * Response: { data: UnmanagedContainerDetails }.
 */
export async function GET(request: Request, context: Context) {
  const { name } = await context.params;

  return handleApiAction(
    request,
    {
      action: "docker.containers.details.get",
      failure: "Failed to read Docker container",
      failureCode: "internal_error",
      meta: { containerName: name },
      knownErrors: [ContainerActionError],
    },
    async () => NextResponse.json({ data: await getUnmanagedContainerDetails(name) }),
  );
}
