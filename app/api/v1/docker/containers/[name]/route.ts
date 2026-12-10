import { NextResponse } from "next/server";
import { createRequestId, logServerAction, withServerTiming } from "@/lib/server/logging/logger";
import { ContainerActionError } from "@/lib/server/modules/docker/unmanaged-containers";
import { getUnmanagedContainerDetails } from "@/lib/server/modules/docker/unmanaged-container-details";
import { requireApiSession } from "@/lib/server/modules/auth/api";

export const runtime = "nodejs";

type Context = { params: Promise<{ name: string }> };

/**
 * GET /api/v1/docker/containers/:name
 *
 * How a container Homeio did not deploy runs: image, ports, data, settings.
 * Response: { data: UnmanagedContainerDetails }.
 */
export async function GET(request: Request, context: Context) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();
  const { name } = await context.params;

  try {
    return await withServerTiming(
      { layer: "api", action: "docker.containers.details.get", requestId, meta: { containerName: name } },
      async () => NextResponse.json({ data: await getUnmanagedContainerDetails(name) }),
    );
  } catch (error) {
    if (error instanceof ContainerActionError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.statusCode });
    }
    logServerAction({
      level: "error",
      layer: "api",
      action: "docker.containers.details.get.response",
      status: "error",
      requestId,
      message: "Failed to read Docker container",
      error,
      meta: { containerName: name },
    });
    return NextResponse.json({ error: "Failed to read Docker container", code: "internal_error" }, { status: 500 });
  }
}
