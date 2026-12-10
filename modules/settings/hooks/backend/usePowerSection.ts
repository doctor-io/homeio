"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { queryKeys } from "@/lib/shared/query-keys";
import { useElevation } from "@/modules/auth/elevation/elevation-provider";
import {
  factoryResetRequest,
  fetchPowerCapabilitiesRequest,
  fetchScheduledRebootRequest,
  rebootNowRequest,
  restartHomeioRequest,
  saveScheduledRebootRequest,
  shutdownNowRequest,
} from "@/modules/settings/hooks/backend/api";
import { DEFAULT_SCHEDULED_REBOOT_CONFIG } from "@/modules/settings/hooks/backend/constants";
import { firstErrorMessage, messageUnlessCancelled } from "@/modules/settings/hooks/backend/errors";
import type { ScheduledRebootConfig } from "@/modules/settings/hooks/backend/types";
import { persistPowerActionState } from "@/modules/settings/hooks/useUpdateRecoveryState";

/** Power: reboot, restart, shutdown, factory reset, and the scheduled reboot. */
export function usePowerSection() {
  const { runElevated } = useElevation();
  const queryClient = useQueryClient();
  const scheduledRebootQuery = useQuery({
    queryKey: queryKeys.powerSchedule,
    queryFn: fetchScheduledRebootRequest,
    staleTime: 60_000,
  });
  const powerCapabilitiesQuery = useQuery({
    queryKey: queryKeys.powerCapabilities,
    queryFn: fetchPowerCapabilitiesRequest,
    staleTime: 5 * 60_000,
  });

  const rebootMutation = useMutation({
    mutationFn: rebootNowRequest,
    onSuccess: () => {
      persistPowerActionState("reboot");
    },
  });

  const restartMutation = useMutation({
    mutationFn: restartHomeioRequest,
    onSuccess: () => {
      persistPowerActionState("restart");
    },
  });

  const shutdownMutation = useMutation({
    mutationFn: shutdownNowRequest,
    onSuccess: () => {
      persistPowerActionState("shutdown");
    },
  });

  const factoryResetMutation = useMutation({
    mutationFn: factoryResetRequest,
    onSuccess: () => {
      persistPowerActionState("factory-reset");
    },
  });

  const scheduledRebootMutation = useMutation({
    mutationFn: saveScheduledRebootRequest,
    onSuccess: async (data) => {
      queryClient.setQueryData(queryKeys.powerSchedule, data);
      await queryClient.invalidateQueries({ queryKey: queryKeys.powerSchedule });
    },
  });

  const power = useMemo(() => {
    const scheduledReboot: ScheduledRebootConfig =
      scheduledRebootQuery.data ?? DEFAULT_SCHEDULED_REBOOT_CONFIG;
    const caps = powerCapabilitiesQuery.data;

    return {
      reboot: {
        available: caps?.reboot ?? false,
        isPending: rebootMutation.isPending,
        error: firstErrorMessage(rebootMutation.error),
      },
      restart: {
        available: caps?.restartHomeio ?? false,
        isPending: restartMutation.isPending,
        error: firstErrorMessage(restartMutation.error),
      },
      shutdown: {
        available: caps?.shutdown ?? false,
        isPending: shutdownMutation.isPending,
        error: firstErrorMessage(shutdownMutation.error),
      },
      factoryReset: {
        available: caps?.factoryReset ?? false,
        isPending: factoryResetMutation.isPending,
        error:
          messageUnlessCancelled(factoryResetMutation.error),
      },
      scheduledReboot: {
        ...scheduledReboot,
        available: caps?.scheduledReboot ?? false,
        isLoading: scheduledRebootQuery.isLoading,
        isPending: scheduledRebootMutation.isPending,
        error: firstErrorMessage(scheduledRebootMutation.error, scheduledRebootQuery.error),
      },
    };
  }, [
    factoryResetMutation.error,
    factoryResetMutation.isPending,
    powerCapabilitiesQuery.data,
    rebootMutation.error,
    rebootMutation.isPending,
    restartMutation.error,
    restartMutation.isPending,
    scheduledRebootMutation.error,
    scheduledRebootMutation.isPending,
    scheduledRebootQuery.data,
    scheduledRebootQuery.error,
    scheduledRebootQuery.isLoading,
    shutdownMutation.error,
    shutdownMutation.isPending,
  ]);

  return {
    power,
    rebootNow: async () => {
      await rebootMutation.mutateAsync(undefined);
    },
    restartHomeio: async () => {
      await restartMutation.mutateAsync(undefined);
    },
    shutdownNow: async () => {
      await shutdownMutation.mutateAsync(undefined);
    },
    saveScheduledReboot: async (input: ScheduledRebootConfig) => {
      await scheduledRebootMutation.mutateAsync(input);
    },
    factoryReset: async () => {
      await runElevated(() => factoryResetMutation.mutateAsync(undefined));
    },
  };
}
