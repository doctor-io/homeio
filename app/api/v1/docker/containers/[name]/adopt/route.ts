import { NextResponse } from "next/server";
import { handleApiAction } from "@/lib/server/http/api-route";
import {
  AdoptConflictError,
  adoptAppIdFor,
  adoptLabelFor,
  adoptRenameMessage,
} from "@/lib/server/modules/apps/adopt-containers";
import { startStoreOperation, StoreOperationError } from "@/lib/server/modules/apps/operations";
import { findInstalledStackByAppId } from "@/lib/server/modules/apps/stacks-repository";
import { ContainerActionError, listUnmanagedContainers } from "@/lib/server/modules/docker/unmanaged-containers";
import { findCustomStoreTemplateByAppId } from "@/lib/server/modules/store/custom-apps";

export const runtime = "nodejs";

type Context = { params: Promise<{ name: string }> };

/**
 * POST /api/v1/docker/containers/:name/adopt
 *
 * Start letting Homeio manage a container it did not deploy, with every
 * container of its compose project. Response: 202 { appId, operationId };
 * follow it on the store operation stream.
 */
export async function POST(request: Request, context: Context) {
  const { name } = await context.params;

  return handleApiAction(
    request,
    {
      action: "docker.containers.adopt.post",
      failure: "Failed to start the takeover",
      failureCode: "internal_error",
      meta: { containerName: name },
      knownErrors: [ContainerActionError, AdoptConflictError, StoreOperationError],
    },
    async () => {
      const container = (await listUnmanagedContainers()).find((entry) => entry.name === name);
      if (!container) throw new ContainerActionError("Container not found", "container_not_found", 404);
      if (container.isHomeio) {
        throw new ContainerActionError("Homeio's own containers can't be taken over", "homeio_container", 409);
      }

      const label = adoptLabelFor(container);
      const appId = adoptAppIdFor(label);
      if ((await findInstalledStackByAppId(appId)) || (await findCustomStoreTemplateByAppId(appId))) {
        throw new AdoptConflictError(adoptRenameMessage(label));
      }

      const { operationId } = await startStoreOperation({ appId, action: "adopt", containerName: name, displayName: label });
      return NextResponse.json({ appId, operationId }, { status: 202 });
    },
  );
}
