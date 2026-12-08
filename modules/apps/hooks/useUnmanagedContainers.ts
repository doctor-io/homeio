"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { UnmanagedContainer } from "@/lib/shared/contracts/docker";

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
