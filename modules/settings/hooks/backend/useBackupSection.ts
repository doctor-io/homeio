"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { dispatchDesktopNotificationEvent } from "@/lib/desktop/notification-events";
import type { SetupRestoreRequest } from "@/lib/shared/contracts/onboarding";
import type { SystemBackupListResponse, SystemBackupSettings } from "@/lib/shared/contracts/system";
import { queryKeys } from "@/lib/shared/query-keys";
import { useElevation } from "@/modules/auth/elevation/elevation-provider";
import {
  fetchSystemBackupsRequest,
  restoreBackupRequest,
  runBackupNowRequest,
  saveBackupSettingsRequest,
} from "@/modules/settings/hooks/backend/api";
import { DEFAULT_BACKUP_ROOT } from "@/modules/settings/hooks/backend/constants";
import { firstErrorMessage, messageUnlessCancelled } from "@/modules/settings/hooks/backend/errors";
import { persistPowerActionState } from "@/modules/settings/hooks/useUpdateRecoveryState";

/** Backups: the schedule, the list, running one now and restoring one. */
export function useBackupSection() {
  const { runElevated } = useElevation();
  const queryClient = useQueryClient();
  const backupsQuery = useQuery({
    queryKey: queryKeys.systemBackups,
    queryFn: fetchSystemBackupsRequest,
    staleTime: 60_000,
  });

  const backupSettingsMutation = useMutation({
    mutationFn: saveBackupSettingsRequest,
    onSuccess: async (data) => {
      queryClient.setQueryData<SystemBackupListResponse | undefined>(
        queryKeys.systemBackups,
        // With nothing cached there is nothing to patch, and inventing a
        // snapshot would mean inventing what this host can do; the refetch
        // below brings the real one.
        (current) => (current ? { ...current, settings: data } : current),
      );
      await queryClient.invalidateQueries({ queryKey: queryKeys.systemBackups });
    },
  });

  const backupRunMutation = useMutation({
    mutationFn: runBackupNowRequest,
    onSuccess: async (data) => {
      dispatchDesktopNotificationEvent({
        id: `backup-run-${data.backup.id}`,
        title: "Backup Completed",
        message: `Backup ${data.backup.id} finished successfully.`,
        kind: "backup-report",
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.systemBackups });
    },
    onError: (error) => {
      dispatchDesktopNotificationEvent({
        id: `backup-run-error-${Date.now()}`,
        title: "Backup Failed",
        message: error instanceof Error ? error.message : "Backup run failed.",
        kind: "backup-report",
      });
    },
  });

  const restoreBackupMutation = useMutation({
    mutationFn: restoreBackupRequest,
    onSuccess: (data, request) => {
      dispatchDesktopNotificationEvent({
        id: `backup-restore-${request.backupId}`,
        title: "Restoring",
        message: "Homeio restarts to finish the restore.",
        kind: "backup-report",
      });
      persistPowerActionState("restore", { restoreId: data.restoreId });
    },
    onError: (error, request) => {
      dispatchDesktopNotificationEvent({
        id: `backup-restore-error-${request.backupId}-${Date.now()}`,
        title: "The restore didn’t start",
        message: error instanceof Error ? error.message : "Try again in a moment.",
        kind: "backup-report",
      });
    },
  });

  const backup = useMemo(() => {
    const snapshot = backupsQuery.data;
    const settings = snapshot?.settings ?? {
      enabled: false,
      frequency: "weekly" as const,
      dayOfWeek: "sunday" as const,
      time: "03:00",
      retentionCount: 7,
    };

    return {
      settings: {
        ...settings,
        isLoading: backupsQuery.isLoading,
        isSaving: backupSettingsMutation.isPending,
        error: firstErrorMessage(backupSettingsMutation.error, backupsQuery.error),
      },
      backups: snapshot?.backups ?? [],
      backupRoot: snapshot?.backupRoot ?? DEFAULT_BACKUP_ROOT,
      availability: snapshot?.availability ?? null,
      isLoading: backupsQuery.isLoading,
      runNow: {
        isPending: backupRunMutation.isPending,
        error: firstErrorMessage(backupRunMutation.error),
      },
      restore: {
        isPending: restoreBackupMutation.isPending,
        error: messageUnlessCancelled(restoreBackupMutation.error),
      },
    };
  }, [
    backupsQuery.data,
    backupsQuery.error,
    backupsQuery.isLoading,
    backupRunMutation.error,
    backupRunMutation.isPending,
    backupSettingsMutation.error,
    backupSettingsMutation.isPending,
    restoreBackupMutation.error,
    restoreBackupMutation.isPending,
  ]);

  return {
    backup,
    saveBackupSettings: async (input: SystemBackupSettings) => {
      await backupSettingsMutation.mutateAsync(input);
    },
    runBackupNow: async () => {
      await backupRunMutation.mutateAsync(undefined);
    },
    restoreBackup: async (request: SetupRestoreRequest) => {
      // Replaces everything on the machine with the archive's contents, so
      // the server asks for the password again; this turns that into a
      // prompt rather than an error the user cannot act on.
      await runElevated(() => restoreBackupMutation.mutateAsync(request));
    },
  };
}
