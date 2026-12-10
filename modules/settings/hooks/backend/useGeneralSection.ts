"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { SYSTEM_TIMEZONE_OPTIONS, type SystemPreferences } from "@/lib/shared/contracts/system";
import { queryKeys } from "@/lib/shared/query-keys";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { fetchSystemPreferencesRequest, saveSystemPreferencesRequest } from "@/modules/settings/hooks/backend/api";
import { firstErrorMessage } from "@/modules/settings/hooks/backend/errors";
import { formatGigabytes, formatUptime } from "@/modules/settings/hooks/backend/formatters";
import { useSystemMetrics } from "@/modules/system/hooks/useSystemMetrics";

/** General settings: what this machine is, and its hostname and timezone. */
export function useGeneralSection() {
  const queryClient = useQueryClient();
  const currentUserQuery = useCurrentUser();
  const systemMetricsQuery = useSystemMetrics();
  const systemPreferencesQuery = useQuery({
    queryKey: queryKeys.systemPreferences,
    queryFn: fetchSystemPreferencesRequest,
    staleTime: 60_000,
  });

  const systemPreferencesMutation = useMutation({
    mutationFn: saveSystemPreferencesRequest,
    onSuccess: async (data) => {
      queryClient.setQueryData(queryKeys.systemPreferences, data);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.systemPreferences }),
        queryClient.invalidateQueries({ queryKey: queryKeys.systemMetrics }),
      ]);
    },
  });

  const general = useMemo(() => {
    const metrics = systemMetricsQuery.data;
    const memory = metrics?.memory;
    const systemPreferences = systemPreferencesQuery.data;

    return {
      hostname: systemPreferences?.hostname ?? metrics?.hostname ?? "--",
      platform: metrics?.platform ?? "--",
      kernel: metrics?.process.nodeVersion ?? "--",
      architecture: metrics?.architecture ?? "--",
      uptime: formatUptime(metrics?.uptimeSeconds),
      appVersion: process.env.NEXT_PUBLIC_APP_VERSION ?? "--",
      username: currentUserQuery.data?.username ?? "--",
      twoFactor: currentUserQuery.data?.twoFactor ?? { enabled: false, enrolledAt: null },
      isDemoMode: currentUserQuery.data?.isDemoMode ?? false,
      cpuSummary:
        metrics?.cpu.normalizedPercent !== undefined
          ? `${metrics.cpu.normalizedPercent.toFixed(0)}% load`
          : "--",
      memorySummary:
        memory && memory.totalBytes > 0
          ? `${formatGigabytes(memory.usedBytes)} / ${formatGigabytes(memory.totalBytes)}`
          : "--",
      temperatureSummary:
        metrics?.temperature.mainCelsius !== null && metrics?.temperature.mainCelsius !== undefined
          ? `${metrics.temperature.mainCelsius.toFixed(1)} C`
          : "--",
      processUptime: formatUptime(metrics?.process.uptimeSeconds),
      isLoading:
        systemMetricsQuery.isLoading ||
        currentUserQuery.isLoading ||
        systemPreferencesQuery.isLoading,
      unavailable: Boolean(systemMetricsQuery.error) || Boolean(systemPreferencesQuery.error),
      warning:
        systemMetricsQuery.error instanceof Error
          ? "System metrics unavailable. Showing placeholders where needed."
          : systemPreferencesQuery.error instanceof Error
            ? "System preferences unavailable."
            : currentUserQuery.error instanceof Error
              ? "User identity unavailable."
              : null,
    };
  }, [
    currentUserQuery.data?.username,
    currentUserQuery.data?.twoFactor,
    currentUserQuery.data?.isDemoMode,
    currentUserQuery.error,
    currentUserQuery.isLoading,
    systemPreferencesQuery.data,
    systemPreferencesQuery.error,
    systemPreferencesQuery.isLoading,
    systemMetricsQuery.data,
    systemMetricsQuery.error,
    systemMetricsQuery.isLoading,
  ]);

  const generalPreferences = useMemo(() => {
    const data = systemPreferencesQuery.data ?? {
      hostname: general.hostname,
      timezone: SYSTEM_TIMEZONE_OPTIONS[0],
    };

    return {
      hostname: data.hostname,
      timezone: data.timezone,
      isLoading: systemPreferencesQuery.isLoading,
      isSaving: systemPreferencesMutation.isPending,
      error: firstErrorMessage(systemPreferencesMutation.error, systemPreferencesQuery.error),
      timezoneOptions:
        data.timezone &&
        !SYSTEM_TIMEZONE_OPTIONS.some((option) => option === data.timezone)
        ? [data.timezone, ...SYSTEM_TIMEZONE_OPTIONS]
        : [...SYSTEM_TIMEZONE_OPTIONS],
    };
  }, [
    general.hostname,
    systemPreferencesMutation.error,
    systemPreferencesMutation.isPending,
    systemPreferencesQuery.data,
    systemPreferencesQuery.error,
    systemPreferencesQuery.isLoading,
  ]);

  return {
    general,
    generalPreferences,
    saveGeneralPreferences: async (input: SystemPreferences) => {
      await systemPreferencesMutation.mutateAsync(input);
    },
  };
}
