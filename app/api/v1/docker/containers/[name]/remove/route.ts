import { NextResponse } from "next/server";
import { z } from "zod";
import { createRequestId, logServerAction, withServerTiming } from "@/lib/server/logging/logger";
import { ContainerActionError } from "@/lib/server/modules/docker/unmanaged-containers";
import { removeUnmanagedContainer } from "@/lib/server/modules/docker/unmanaged-container-details";
import { requireApiSession } from "@/lib/server/modules/auth/api";

export const runtime = "nodejs";

const removeSchema = z.object({
  deleteVolumes: z.boolean(),
  deleteImage: z.boolean(),
});

type Context = { params: Promise<{ name: string }> };

/**
 * POST /api/v1/docker/containers/:name/remove
 *
 * Delete a container Homeio did not deploy, and optionally its volumes and image.
 * Body: { deleteVolumes: boolean, deleteImage: boolean }. Response: { data: RemoveContainerResult }.
 */
export async function POST(request: Request, context: Context) {
  const apiSession = await requireApiSession(request);
  if (apiSession.response) return apiSession.response;
  const requestId = createRequestId();
  const { name } = await context.params;
  const parsed = removeSchema.safeParse(await request.json().catch(() => null));

  if (!parsed.success) {
    return NextResponse.json({ error: "Say whether to delete its data and its image", code: "invalid_body" }, { status: 400 });
  }

  try {
    return await withServerTiming(
      { layer: "api", action: "docker.containers.remove.post", requestId, meta: { containerName: name, ...parsed.data } },
      async () => NextResponse.json({ data: await removeUnmanagedContainer(name, parsed.data) }),
    );
  } catch (error) {
    if (error instanceof ContainerActionError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.statusCode });
    }
    logServerAction({
      level: "error",
      layer: "api",
      action: "docker.containers.remove.post.response",
      status: "error",
      requestId,
      message: "Failed to remove Docker container",
      error,
      meta: { containerName: name },
    });
    return NextResponse.json({ error: "Failed to remove Docker container", code: "internal_error" }, { status: 500 });
  }
}
