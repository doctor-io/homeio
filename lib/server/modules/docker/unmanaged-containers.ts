import "server-only";

import { hostname } from "node:os";
import {
  listContainers,
  publishedPorts,
  runContainerAction,
  type ContainerAction,
  type DockerContainer,
} from "@/lib/server/modules/docker/stats";
import { listContainerCustomizations } from "@/lib/server/modules/docker/container-customizations";
import { listInstalledStacksFromDb } from "@/lib/server/modules/apps/stacks-repository";
import { logServerAction } from "@/lib/server/logging/logger";
import { homeioComponentOf } from "@/lib/server/modules/integrations/cloudflared-connectors";
import {
  parseDockerStatusLine,
  summarizeContainers,
} from "@/lib/shared/app-condition";
import type { UnmanagedContainer } from "@/lib/shared/contracts/docker";

const COMPOSE_PROJECT_LABEL = "com.docker.compose.project";

export type { UnmanagedContainer };

/** container_name values in the Docker install's docker-compose.yml. */
const HOMEIO_CONTAINER_NAMES = new Set(["homeio", "homeio-db"]);

function toContainerName(names: string[] | undefined, id: string) {
  const first = names?.[0]?.trim() ?? "";
  // Docker prefixes container names with a slash.
  const stripped = first.startsWith("/") ? first.slice(1) : first;
  return stripped.length > 0 ? stripped : id.slice(0, 12);
}

/** Inside a container the hostname is the start of its id. */
function isOwnContainer(container: DockerContainer, ownHostname: string) {
  return ownHostname.length >= 12 && container.Id.startsWith(ownHostname);
}

/**
 * Homeio itself or its database, both of which must stay up. When Homeio runs
 * in Docker, everything in its own compose project is ours; the container
 * names from docker-compose.yml cover a renamed hostname.
 */
export function homeioContainerMatcher(containers: DockerContainer[], ownHostname = hostname()) {
  const homeioProject =
    containers.find((container) => isOwnContainer(container, ownHostname))?.Labels?.[COMPOSE_PROJECT_LABEL] ?? null;

  return (container: DockerContainer, name: string) =>
    isOwnContainer(container, ownHostname) ||
    (homeioProject !== null && container.Labels?.[COMPOSE_PROJECT_LABEL] === homeioProject) ||
    HOMEIO_CONTAINER_NAMES.has(name);
}

/**
 * Containers running on this host that Homeio did not deploy.
 *
 * Homeio drives its own apps through `docker compose -p <stackName>`, so a
 * container whose compose project matches a known stack is ours. Everything
 * else was started by something else -- CasaOS, Portainer, a bare `docker run`
 * -- and can be started, stopped and restarted, but not edited. Homeio's own components, such as the
 * Cloudflare connector, are neither: they live in Settings.
 */
export async function listUnmanagedContainers(): Promise<UnmanagedContainer[]> {
  const [containers, stacks, customizations] = await Promise.all([
    listContainers(),
    listInstalledStacksFromDb().catch((error) => {
      logServerAction({
        level: "warn",
        layer: "service",
        action: "docker.unmanaged-containers",
        status: "error",
        message: "Could not read installed stacks; treating all containers as unmanaged",
        error,
      });
      return [];
    }),
    listContainerCustomizations(),
  ]);

  const managedProjects = new Set(stacks.map((stack) => stack.stackName));
  const isHomeio = homeioContainerMatcher(containers);

  return containers
    .filter((container) => {
      if (homeioComponentOf(container)) return false;
      const project = container.Labels?.[COMPOSE_PROJECT_LABEL];
      return !project || !managedProjects.has(project);
    })
    .map((container) => {
      const name = toContainerName(container.Names, container.Id);
      const customization = customizations.get(name);
      const project = container.Labels?.[COMPOSE_PROJECT_LABEL] ?? null;
      return {
        id: container.Id,
        name,
        image: container.Image ?? "",
        state: container.State ?? "unknown",
        status: container.Status ?? "",
        condition: summarizeContainers([
          { state: container.State ?? "unknown", ...parseDockerStatusLine(container.Status ?? "") },
        ]),
        composeProject: project,
        displayName: customization?.displayName ?? null,
        iconUrl: customization?.iconUrl ?? null,
        dashboardUrl: customization?.dashboardUrl ?? null,
        // ponytail: first TCP port, may be an API port; the custom link overrides it.
        webUiPort: publishedPorts(container).find((entry) => entry.protocol === "tcp")?.port ?? null,
        isHomeio: isHomeio(container, name),
      };
    })
    .sort((left, right) => left.name.localeCompare(right.name));
}

export class ContainerActionError extends Error {
  constructor(
    message: string,
    readonly code: "container_not_found" | "homeio_container",
    readonly statusCode: number,
  ) {
    super(message);
  }
}

/**
 * Start, stop or restart a container Homeio did not deploy. Only containers in
 * that list qualify, so this never touches an app Homeio manages, one of its
 * components, or Homeio itself.
 */
export async function controlUnmanagedContainer(name: string, action: ContainerAction) {
  const container = (await listUnmanagedContainers()).find((entry) => entry.name === name);
  if (!container) {
    throw new ContainerActionError("Container not found", "container_not_found", 404);
  }
  if (container.isHomeio) {
    throw new ContainerActionError("Homeio's own containers can't be controlled from here", "homeio_container", 409);
  }
  await runContainerAction(container.id, action);
}
