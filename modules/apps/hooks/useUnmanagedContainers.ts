"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  RemoveContainerResult,
  UnmanagedContainer,
  UnmanagedContainerDetails,
} from "@/lib/shared/contracts/docker";
import { queryKeys } from "@/lib/shared/query-keys";

async function fetchUnmanagedContainers() {
  const response = await fetch("/api/v1/docker/containers", {
    cache: "no-store",
  });

  if (!response.ok) {
    throw new Error(`Failed to fetch containers (${response.status})`);
  }

  const json = (await response.json()) as { data: UnmanagedContainer[] };
  return json.data;
}

export function useUnmanagedContainers() {
  return useQuery({
    queryKey: ["docker", "unmanaged-containers"] as const,
    queryFn: fetchUnmanagedContainers,
    staleTime: 30_000,
    // Nothing else refreshes these: a container started or stopped outside Homeio would stay stale.
    refetchInterval: 30_000,
    refetchOnWindowFocus: false,
    placeholderData: (previousData) => previousData,
  });
}

export type ContainerAction = "start" | "stop" | "restart";

async function postContainerAction(containerName: string, action: ContainerAction) {
  const response = await fetch(
    `/api/v1/docker/containers/${encodeURIComponent(containerName)}/action`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    },
  );

  if (!response.ok) {
    const json = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(json?.error ?? `Failed to ${action} the container (${response.status})`);
  }
}

/** Start, stop or restart a container Homeio did not deploy. */
export function useContainerAction() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ containerName, action }: { containerName: string; action: ContainerAction }) =>
      postContainerAction(containerName, action),
    onSettled: () =>
      queryClient.invalidateQueries({
        queryKey: ["docker", "unmanaged-containers"],
      }),
  });
}

const containerPath = (containerName: string) => `/api/v1/docker/containers/${encodeURIComponent(containerName)}`;

/** The JSON answer, or the server's own error message. */
async function containerRequest<T>(url: string, fallback: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const json = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!response.ok || !json) throw new Error(json?.error ?? `${fallback} (${response.status})`);
  return json;
}

/** How a container Homeio did not deploy runs; idle without a name. */
export function useContainerDetails(name: string | null) {
  return useQuery({
    queryKey: ["docker", "container", name] as const,
    queryFn: async () =>
      (await containerRequest<{ data: UnmanagedContainerDetails }>(containerPath(name!), "Failed to read the container", { cache: "no-store" })).data,
    enabled: name !== null,
    staleTime: 10_000,
  });
}

/** Delete a container Homeio did not deploy, and optionally its data and image. */
export function useRemoveContainer() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ containerName, deleteVolumes, deleteImage }: { containerName: string; deleteVolumes: boolean; deleteImage: boolean }) =>
      (
        await containerRequest<{ data: RemoveContainerResult }>(`${containerPath(containerName)}/remove`, "Failed to remove the container", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ deleteVolumes, deleteImage }),
        })
      ).data,
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["docker", "unmanaged-containers"] }),
  });
}

/** Start letting Homeio manage a container; follow the returned operation for progress. */
export function useAdoptContainer() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ containerName }: { containerName: string }) =>
      containerRequest<{ appId: string; operationId: string }>(`${containerPath(containerName)}/adopt`, "Failed to take over the container", {
        method: "POST",
      }),
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ["docker", "unmanaged-containers"] }),
        queryClient.invalidateQueries({ queryKey: queryKeys.installedApps }),
      ]),
  });
}
