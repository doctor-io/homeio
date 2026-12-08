"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef } from "react";
import { toast } from "sonner";
import type { SystemUpdateStatus } from "@/lib/shared/contracts/system";
import { queryKeys } from "@/lib/shared/query-keys";
import {
  applySystemUpdateRequest,
  checkSystemUpdatesRequest,
  fetchSystemUpdatesRequest,
} from "@/modules/settings/hooks/backend/api";
import { CHECK_UPDATES_COOLDOWN_MS } from "@/modules/settings/hooks/backend/constants";
import { firstErrorMessage } from "@/modules/settings/hooks/backend/errors";
import {
  persistPowerActionState,
  useUpdateRecoveryState,
} from "@/modules/settings/hooks/useUpdateRecoveryState";

/** Homeio's own updates: the status, a check, and applying one. */
export function useUpdatesSection() {
  const queryClient = useQueryClient();
  const { isUpdateRecoveryActive, setIsUpdateRecoveryActive } = useUpdateRecoveryState();
  const systemUpdatesQuery = useQuery({
    queryKey: queryKeys.systemUpdates,
    queryFn: fetchSystemUpdatesRequest,
    staleTime: 60_000,
    enabled: !isUpdateRecoveryActive,
  });

  const lastCheckedAtRef = useRef<number | null>(null);

  const checkUpdatesMutation = useMutation({
    mutationFn: checkSystemUpdatesRequest,
    onSuccess: async (data) => {
      lastCheckedAtRef.current = Date.now();
      queryClient.setQueryData(queryKeys.systemUpdates, data);
      await queryClient.invalidateQueries({ queryKey: queryKeys.systemUpdates });
    },
  });

  const applySystemUpdateMutation = useMutation({
    mutationFn: applySystemUpdateRequest,
  });

  /** `quiet`: the check Updates runs by itself on opening only speaks up for news. */
  async function checkForUpdates({ quiet = false }: { quiet?: boolean } = {}) {
    if (checkUpdatesMutation.isPending || isUpdateRecoveryActive) return;

    const lastChecked = lastCheckedAtRef.current;
    if (lastChecked !== null && Date.now() - lastChecked < CHECK_UPDATES_COOLDOWN_MS) {
      if (quiet) return;
      const currentStatus = queryClient.getQueryData<SystemUpdateStatus>(queryKeys.systemUpdates);
      if (currentStatus?.updateAvailable && currentStatus.latestVersion) {
        toast.success(`Homeio ${currentStatus.latestVersion} is available.`);
      } else if (currentStatus?.latestVersion) {
        toast.success("Homeio is already up to date.");
      } else {
        toast.info("Update check ran recently. Please wait a moment before trying again.");
      }
      return;
    }

    try {
      const data = await checkUpdatesMutation.mutateAsync(undefined);
      if (data.updateAvailable && data.latestVersion) {
        toast.success(`Homeio ${data.latestVersion} is available.`);
      } else if (!quiet) {
        toast.success("Homeio is already up to date.");
      }
      return data;
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Failed to check for Homeio updates.",
      );
      throw error;
    }
  }

  const updates = useMemo(() => {
    const data = systemUpdatesQuery.data ?? {
      currentVersion: process.env.NEXT_PUBLIC_APP_VERSION ?? "--",
      latestVersion: null,
      updateAvailable: false,
      checkedAt: null,
      canSelfUpdate: true,
    };

    return {
      currentVersion: data.currentVersion,
      latestVersion: data.latestVersion,
      updateAvailable: data.updateAvailable,
      checkedAt: data.checkedAt,
      canSelfUpdate: data.canSelfUpdate !== false,
      isLoading: systemUpdatesQuery.isLoading,
      unavailable: !isUpdateRecoveryActive && Boolean(systemUpdatesQuery.error),
      warning:
        isUpdateRecoveryActive
          ? null
          : systemUpdatesQuery.error
            ? "Homeio update status unavailable."
            : null,
      isChecking: checkUpdatesMutation.isPending,
      isApplying: applySystemUpdateMutation.isPending,
      checkError:
        isUpdateRecoveryActive ? null : firstErrorMessage(checkUpdatesMutation.error),
      applyError:
        isUpdateRecoveryActive ? null : firstErrorMessage(applySystemUpdateMutation.error),
      isRecoveryActive: isUpdateRecoveryActive,
    };
  }, [
    applySystemUpdateMutation.error,
    applySystemUpdateMutation.isPending,
    checkUpdatesMutation.error,
    checkUpdatesMutation.isPending,
    isUpdateRecoveryActive,
    systemUpdatesQuery.data,
    systemUpdatesQuery.error,
    systemUpdatesQuery.isLoading,
  ]);

  async function applySystemUpdate() {
    if (isUpdateRecoveryActive || applySystemUpdateMutation.isPending ||
      !updates.updateAvailable || !updates.latestVersion || !updates.canSelfUpdate) return;

    try {
      await applySystemUpdateMutation.mutateAsync(updates.latestVersion);
    } catch {
      return;
    }

    setIsUpdateRecoveryActive(true);
    persistPowerActionState("update", {
      requestDispatchedAt: new Date().toISOString(),
    });
    window.location.replace("/updating");
  }

  return { updates, checkForUpdates, applySystemUpdate };
}
