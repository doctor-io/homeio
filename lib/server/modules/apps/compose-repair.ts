import "server-only";

import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { logServerAction } from "@/lib/server/logging/logger";
import { composeFromContainers, type InspectedContainer, type InspectedImage } from "@/lib/server/modules/apps/compose-from-containers";
import { resolveInstalledComposePath } from "@/lib/server/modules/apps/installed-compose-path";
import { listInstalledStacksFromDb, patchInstalledStackMeta } from "@/lib/server/modules/apps/stacks-repository";
import { dockerRequest, listContainers } from "@/lib/server/modules/docker/stats";
import { resolveStoreStacksRoot } from "@/lib/server/storage/data-root";
import { writeFileAtomic } from "@/lib/server/storage/write-file-atomic";

/**
 * The Docker image of 1.10 wrote each app's compose file inside its own
 * container (/app/DATA/Apps), so replacing the image loses them. The apps keep
 * running but read "unknown", and many are not in today's catalogue to redeploy
 * from. Once per start, write those files back from the running containers.
 */
export async function repairMissingComposeFiles() {
  const stacks = await listInstalledStacksFromDb();
  const missing = stacks.filter((stack) => !existsSync(resolveInstalledComposePath(stack)));
  if (missing.length === 0) return;

  const all = await listContainers();
  for (const stack of missing) {
    const found = all.filter((c) => c.Labels?.["com.docker.compose.project"] === stack.stackName);
    if (found.length === 0) {
      logServerAction({ level: "warn", layer: "service", action: "apps.compose-repair", status: "error", message: `No files and no containers for ${stack.appId}` });
      continue;
    }

    try {
      const containers = await Promise.all(
        found.map(async ({ Id }) => {
          const container = await dockerRequest<InspectedContainer & { Image: string }>(`/containers/${Id}/json`);
          const image = await dockerRequest<InspectedImage>(`/images/${encodeURIComponent(container.Image)}/json`).catch(() => ({}));
          return { container, image };
        }),
      );

      const dir = path.join(resolveStoreStacksRoot(), stack.appId);
      await mkdir(dir, { recursive: true });
      const composePath = path.join(dir, "docker-compose.yml");
      await writeFileAtomic(composePath, composeFromContainers(stack.stackName, containers));
      // The compose runner passes this file along; the values are in the compose file.
      await writeFileAtomic(path.join(dir, ".env"), "");
      await patchInstalledStackMeta(stack.appId, { composePath });
      logServerAction({ level: "info", layer: "service", action: "apps.compose-repair", status: "success", message: `Rebuilt ${composePath} from ${containers.length} running container(s)` });
    } catch (error) {
      logServerAction({ level: "error", layer: "service", action: "apps.compose-repair", status: "error", message: `Could not rebuild the files of ${stack.appId}`, error });
    }
  }
}
