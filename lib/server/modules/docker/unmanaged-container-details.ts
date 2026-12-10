import "server-only";

import { dockerCall, dockerFailed } from "@/lib/server/modules/docker/engine";
import { dockerRequest, listContainers } from "@/lib/server/modules/docker/stats";
import { deleteContainerCustomization } from "@/lib/server/modules/docker/container-customizations";
import {
  ContainerActionError,
  listUnmanagedContainers,
  type UnmanagedContainer,
} from "@/lib/server/modules/docker/unmanaged-containers";
import {
  extraEnv,
  type InspectedContainer,
  type InspectedImage,
} from "@/lib/server/modules/apps/compose-from-containers";
import type {
  ContainerMount,
  RemoveContainerResult,
  UnmanagedContainerDetails,
} from "@/lib/shared/contracts/docker";

type Inspected = InspectedContainer & { Image: string };
type VolumeUsage = { Volumes?: { Name: string; UsageData?: { Size?: number } | null }[] | null };

const WORKING_DIR_LABEL = "com.docker.compose.project.working_dir";

/** The same guard as start/stop/restart: only listed containers, never Homeio's own. */
async function findUnmanaged(name: string): Promise<{ container: UnmanagedContainer; all: UnmanagedContainer[] }> {
  const all = await listUnmanagedContainers();
  const container = all.find((entry) => entry.name === name);
  if (!container) {
    throw new ContainerActionError("Container not found", "container_not_found", 404);
  }
  if (container.isHomeio) {
    throw new ContainerActionError("Homeio's own containers can't be changed from here", "homeio_container", 409);
  }
  return { container, all };
}

const sizeOf = (bytes: number | undefined) => (typeof bytes === "number" && bytes >= 0 ? bytes : null);

async function volumeSizes(): Promise<Map<string, number | null>> {
  try {
    const usage = await dockerRequest<VolumeUsage>("/system/df?type=volume");
    return new Map((usage.Volumes ?? []).map((volume) => [volume.Name, sizeOf(volume.UsageData?.Size)]));
  } catch {
    return new Map();
  }
}

export async function getUnmanagedContainerDetails(name: string): Promise<UnmanagedContainerDetails> {
  const { container, all } = await findUnmanaged(name);
  const inspected = await dockerRequest<Inspected>(`/containers/${container.id}/json`);
  const [image, everyContainer] = await Promise.all([
    dockerRequest<InspectedImage & { Size?: number }>(`/images/${encodeURIComponent(inspected.Image)}/json`).catch(
      () => ({}) as InspectedImage & { Size?: number },
    ),
    listContainers(),
  ]);

  const rawMounts = inspected.Mounts ?? [];
  const sizes = rawMounts.some((mount) => mount.Type === "volume") ? await volumeSizes() : new Map<string, number | null>();
  const mounts: ContainerMount[] = rawMounts
    .filter((mount) => mount.Type === "volume" || mount.Type === "bind")
    .map((mount) => {
      const kind = mount.Type === "volume" ? "volume" : "bind";
      const source = kind === "volume" ? (mount.Name ?? mount.Source) : mount.Source;
      return { kind, source, target: mount.Destination, readOnly: !mount.RW, sizeBytes: kind === "volume" ? (sizes.get(source) ?? null) : null };
    });

  const ports = Object.entries(inspected.HostConfig.PortBindings ?? {}).flatMap(([port, bindings]) =>
    (bindings ?? []).filter((binding) => binding.HostPort).map((binding) => `${binding.HostPort} → ${port.replace(/\/tcp$/, "")}`),
  );

  const restart = inspected.HostConfig.RestartPolicy?.Name;
  const project = container.composeProject;
  const siblings = project ? all.filter((entry) => entry.composeProject === project && entry.name !== name).map((entry) => entry.name) : [];

  return {
    name,
    image: inspected.Config.Image,
    imageSizeBytes: sizeOf(image.Size),
    imageUsedElsewhere: everyContainer.some((entry) => entry.Id !== container.id && entry.ImageID === inspected.Image),
    ports,
    mounts,
    restart: restart && restart !== "no" ? restart : null,
    envCount: extraEnv(inspected, image).length,
    composeWorkingDir: inspected.Config.Labels?.[WORKING_DIR_LABEL] ?? null,
    projectContainers: [name, ...siblings],
  };
}

/**
 * Delete a container Homeio did not deploy. Bind folders are never touched;
 * a volume or image another container still uses is kept and reported.
 */
export async function removeUnmanagedContainer(
  name: string,
  options: { deleteVolumes: boolean; deleteImage: boolean },
): Promise<RemoveContainerResult> {
  const { container } = await findUnmanaged(name);
  const inspected = await dockerRequest<Inspected>(`/containers/${container.id}/json`);

  // No v=true: anonymous volumes go only when the operator asked for its data to go.
  const removed = await dockerCall(`/containers/${container.id}?force=true`, { method: "DELETE" });
  if (dockerFailed(removed) && removed.statusCode !== 404) {
    throw new Error(`Docker could not remove ${name} (${removed.statusCode}): ${removed.body}`);
  }
  await deleteContainerCustomization(name);

  const keptVolumes: string[] = [];
  if (options.deleteVolumes) {
    for (const mount of inspected.Mounts ?? []) {
      if (mount.Type !== "volume" || !mount.Name) continue;
      const response = await dockerCall(`/volumes/${encodeURIComponent(mount.Name)}`, { method: "DELETE" });
      if (dockerFailed(response) && response.statusCode !== 404) keptVolumes.push(mount.Name);
    }
  }

  let imageKept = true;
  if (options.deleteImage) {
    const response = await dockerCall(`/images/${encodeURIComponent(inspected.Config.Image)}`, { method: "DELETE" });
    imageKept = dockerFailed(response) && response.statusCode !== 404;
  }

  return { keptVolumes, imageKept };
}
