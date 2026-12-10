"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { queryKeys } from "@/lib/shared/query-keys";
import { pruneDockerImagesRequest, pruneDockerVolumesRequest } from "@/modules/settings/hooks/backend/api";
import { firstErrorMessage } from "@/modules/settings/hooks/backend/errors";
import { mapContainerToViewModel } from "@/modules/settings/hooks/backend/formatters";
import { useDockerInfo } from "@/modules/system/hooks/useDockerInfo";
import { useDockerStatsSnapshot } from "@/modules/system/hooks/useDockerStats";

/** The Docker section: containers, engine details, and pruning. */
export function useDockerSection() {
  const queryClient = useQueryClient();
  const dockerStatsSnapshot = useDockerStatsSnapshot();
  const dockerInfoQuery = useDockerInfo();

  const pruneImagesMutation = useMutation({
    mutationFn: pruneDockerImagesRequest,
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.dockerInfo }),
        queryClient.invalidateQueries({ queryKey: queryKeys.systemMetrics }),
      ]);
    },
  });

  const pruneVolumesMutation = useMutation({
    mutationFn: pruneDockerVolumesRequest,
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.dockerInfo }),
        queryClient.invalidateQueries({ queryKey: queryKeys.systemMetrics }),
      ]);
    },
  });

  const docker = useMemo(() => {
    const containers = dockerStatsSnapshot.stats.map(mapContainerToViewModel);
    const info = dockerInfoQuery.data;

    return {
      containers,
      total: containers.length,
      running: containers.filter((container) => container.status === "running").length,
      images: info ? String(info.images) : "--",
      engineVersion: info?.engineVersion ?? "--",
      composeVersion: info?.composeVersion ?? "--",
      storageDriver: info?.storageDriver ?? "--",
      cgroupDriver: info?.cgroupDriver ?? "--",
      isLoading: dockerStatsSnapshot.isLoading || dockerInfoQuery.isLoading,
      unavailable: Boolean(dockerStatsSnapshot.error),
      warning: dockerStatsSnapshot.error
        ? "Docker stats unavailable."
        : dockerInfoQuery.error
          ? "Docker engine info unavailable."
          : null,
      pruneImages: {
        isPending: pruneImagesMutation.isPending,
        error: firstErrorMessage(pruneImagesMutation.error),
      },
      pruneVolumes: {
        isPending: pruneVolumesMutation.isPending,
        error: firstErrorMessage(pruneVolumesMutation.error),
      },
    };
  }, [
    dockerInfoQuery.data,
    dockerInfoQuery.error,
    dockerInfoQuery.isLoading,
    dockerStatsSnapshot.error,
    dockerStatsSnapshot.isLoading,
    dockerStatsSnapshot.stats,
    pruneImagesMutation.error,
    pruneImagesMutation.isPending,
    pruneVolumesMutation.error,
    pruneVolumesMutation.isPending,
  ]);

  return {
    docker,
    pruneDockerImages: async () => {
      await pruneImagesMutation.mutateAsync(undefined);
    },
    pruneDockerVolumes: async () => {
      await pruneVolumesMutation.mutateAsync(undefined);
    },
  };
}
