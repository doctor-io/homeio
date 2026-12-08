"use client";

import { useMemo } from "react";
import { createSettingsCapabilities } from "@/modules/settings/hooks/backend/capabilities";
import { useBackupSection } from "@/modules/settings/hooks/backend/useBackupSection";
import { useDockerSection } from "@/modules/settings/hooks/backend/useDockerSection";
import { useGeneralSection } from "@/modules/settings/hooks/backend/useGeneralSection";
import { useNetworkSection } from "@/modules/settings/hooks/backend/useNetworkSection";
import { usePowerSection } from "@/modules/settings/hooks/backend/usePowerSection";
import { useSecuritySection } from "@/modules/settings/hooks/backend/useSecuritySection";
import { useStorageSection } from "@/modules/settings/hooks/backend/useStorageSection";
import { useUpdatesSection } from "@/modules/settings/hooks/backend/useUpdatesSection";

/**
 * Everything the Settings window reads and does, one hook per section under
 * ./backend; this assembles them in the shape the window takes.
 */
export function useSettingsBackend() {
  const { general, generalPreferences, saveGeneralPreferences } = useGeneralSection();
  const network = useNetworkSection();
  const storage = useStorageSection();
  const { docker, pruneDockerImages, pruneDockerVolumes } = useDockerSection();
  const { security, saveSecuritySettings } = useSecuritySection();
  const { backup, saveBackupSettings, runBackupNow, restoreBackup } = useBackupSection();
  const { updates, checkForUpdates, applySystemUpdate } = useUpdatesSection();
  const { power, rebootNow, restartHomeio, shutdownNow, saveScheduledReboot, factoryReset } = usePowerSection();
  const capabilities = useMemo(() => createSettingsCapabilities(), []);

  return {
    general,
    generalPreferences,
    network,
    storage,
    docker,
    security,
    backup,
    updates,
    power,
    capabilities,
    actions: {
      checkForUpdates,
      applySystemUpdate,
      saveGeneralPreferences,
      saveSecuritySettings,
      saveBackupSettings,
      runBackupNow,
      restoreBackup,
      rebootNow,
      restartHomeio,
      shutdownNow,
      saveScheduledReboot,
      pruneDockerImages,
      pruneDockerVolumes,
      factoryReset,
    },
  };
}
