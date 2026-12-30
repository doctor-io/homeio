export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // First, so an extension's routes are registered before the server takes
    // its first request. No-op unless HOMEIO_EXTENSIONS_ENTRY is set.
    const { loadExtensions } = await import(
      "@/lib/server/modules/extensions/loader"
    );
    await loadExtensions();

    // Operations left "running" by the last process can never finish. Once per
    // start, here: from a module's top level it also ran whenever that module
    // was loaded again (each route compiled in dev, a second bundle layer) and
    // failed installs that were still going.
    const { markStaleOperationsAsError } = await import(
      "@/lib/server/modules/apps/stacks-repository"
    );
    await markStaleOperationsAsError().catch(() => undefined);

    // Before the first sign-in after a restore, or it would ask for a code no one can give.
    const { turnOffUnreadableTwoFactor } = await import("@/lib/server/modules/auth/restored-two-factor");
    await turnOffUnreadableTwoFactor();

    // Not awaited: Docker may answer slowly, and the server should still start.
    const { repairMissingComposeFiles } = await import("@/lib/server/modules/apps/compose-repair");
    void repairMissingComposeFiles().catch((error) => console.error("[apps] Compose repair failed:", error));

    // After an update run by an older updater (1.x): apply the system part it
    // left out, once, in the background. No-op when it is already in place.
    const { finishSystemUpdateIfNeeded } = await import("@/lib/server/modules/system/system-finish");
    void finishSystemUpdateIfNeeded().catch((error) => console.error("[update] System finish failed to start:", error));

    // Drives mounted at startup by an older version could stop the server from booting without them.
    const { repairStartupMounts } = await import("@/lib/server/modules/system/disk-service");
    void repairStartupMounts().catch((error) => console.error("[disks] Startup mount repair failed:", error));

    // Shared folders lose their bind mount and Samba at each reboot.
    const { restoreLocalFolderShares } = await import("@/lib/server/modules/files/local-sharing");
    void restoreLocalFolderShares().catch((error) => console.error("[files] Share restore failed:", error));

    const { recoverInterruptedBackup, refreshScheduledBackupService } = await import("@/lib/server/modules/system/backup-service");
    void recoverInterruptedBackup().catch((error) => console.error("[backup] Recovery of a cut-off backup failed:", error));
    void refreshScheduledBackupService().catch((error) => console.error("[backup] Schedule refresh failed:", error));

    const { startScheduledTaskRunner } = await import(
      "@/lib/server/modules/scheduled-tasks/runner"
    );
    startScheduledTaskRunner();

    const { startAppAutoUpdater } = await import("@/lib/server/modules/apps/auto-update");
    startAppAutoUpdater();

    const { startUsbPoller } = await import(
      "@/lib/server/modules/files/usb-storage"
    );
    startUsbPoller();

    // No-op unless HOMEIO_AUTOHEAL is true — the service checks the flag and
    // logs which way it went, so a server that is not healing says so.
    const { startAppHealthService } = await import(
      "@/lib/server/modules/apps/health-service"
    );
    startAppHealthService();

    // Photos: a first scan of Pictures 30 s after start, then every 10 minutes.
    const { startPhotoLibrary } = await import("@/lib/server/modules/photos/library");
    startPhotoLibrary();
    // Faces and search: reads new photos every minute while it is turned on.
    const { startSmartWorker } = await import("@/lib/server/modules/photos/smart");
    startSmartWorker();

    // Daily check of the Let's Encrypt certificates for domains on this network.
    const { startCertificateRenewal } = await import("@/lib/server/modules/network/domains");
    startCertificateRenewal();

    // The homeio.me plan: tells the owner before and after it ends.
    const { startRemoteAccessChecks } = await import("@/lib/server/modules/remote-access/notices");
    startRemoteAccessChecks();

    // VPN: rebuilt if this version writes another config, names refreshed otherwise.
    const { ensureVpn } = await import("@/lib/server/modules/vpn/service");
    void ensureVpn();

    const { startStoreCatalogSync } = await import(
      "@/lib/server/modules/store/catalog-sync"
    );
    startStoreCatalogSync();

    const { startTelemetry } = await import(
      "@/lib/server/modules/telemetry/service"
    );
    startTelemetry();

    const { startMetricsHistory } = await import(
      "@/lib/server/modules/system/metrics-history"
    );
    startMetricsHistory();

    const { startAppAvailabilityHistory } = await import("@/lib/server/modules/apps/availability-history");
    startAppAvailabilityHistory();
  }
}
