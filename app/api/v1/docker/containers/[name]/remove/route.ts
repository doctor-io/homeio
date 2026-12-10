import { NextResponse } from "next/server";
import { z } from "zod";
import { handleApiAction } from "@/lib/server/http/api-route";
import { ContainerActionError } from "@/lib/server/modules/docker/unmanaged-containers";
import { removeUnmanagedContainer } from "@/lib/server/modules/docker/unmanaged-container-details";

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
  const { name } = await context.params;
  return handleApiAction(
    request,
    {
      action: "docker.containers.remove.post",
      failure: "Failed to remove Docker container",
      failureCode: "internal_error",
      meta: { containerName: name },
      knownErrors: [ContainerActionError],
    },
    async () => {
      const parsed = removeSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) {
        return NextResponse.json({ error: "Say whether to delete its data and its image", code: "invalid_body" }, { status: 400 });
      }
      return NextResponse.json({ data: await removeUnmanagedContainer(name, parsed.data) });
    },
  );
}
