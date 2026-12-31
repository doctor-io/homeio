export async function register() {
  // Route collection and prerendering must not run host jobs or query a build-only database.
  if (process.env.NEXT_PHASE === "phase-production-build" || process.env.npm_lifecycle_event === "build") return;
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // First, so an extension's routes are registered before the server takes
    // its first request. No-op unless HOMEIO_EXTENSIONS_ENTRY is set.
    const { loadExtensions } = await import(
      "@/lib/server/modules/extensions/loader"
    );
    await loadExtensions();

    // Native HA (opt-in, HOMEIO_HA_ENABLED): resolve the writer disposition
    // before any shared-writer service starts. Disabled = standalone, every
    // service below runs exactly as before. Enabled standby/quarantined/
    // unverified nodes keep node-local services only (metrics, USB, HA
    // management) and never start protected workloads or shared jobs.
    const { startHaRuntime } = await import("@/lib/server/modules/ha/runtime");
    if (process.env.HOMEIO_HA_ENABLED === "true") {
      const haService = await import("@/lib/server/modules/ha/service").catch(() => null);
      haService?.registerHaOwnershipVerifier();
    }
    const haStatus = await startHaRuntime();
    const haShared = haStatus.sharedWrites;
    if (haStatus.enabled) {
      // Control listener + replication scheduler: only with HA enabled and a
      // configured private listen host; failures never unblock shared writes.
      void (async () => {
        try {
          const { serverEnv } = await import("@/lib/server/env");
          const service = await import("@/lib/server/modules/ha/service");
          const config = await service.getHaConfig();
          // Claimed standby that consented to automated setup: serve the
          // pinned setup channel until admission hands the port over.
          // Setup listener FIRST: it owns the HA port pre-admission, and
          // starting the control listener first made it unreachable after
          // a container restart (port already bound).
          const setupListening = await service.ensureHaSetupListener().catch(() => false);
          if (!setupListening && config && serverEnv.HOMEIO_HA_LISTEN_HOST) {
            await service.startHaControlListenerService(serverEnv.HOMEIO_HA_LISTEN_HOST);
          }
          if (config?.replicationIntervalMinutes) {
            const { startReplicationScheduler } = await import("@/lib/server/modules/ha/coordinator");
            const { getHaStatus } = await import("@/lib/server/modules/ha/runtime");
            startReplicationScheduler({
              intervalMinutes: config.replicationIntervalMinutes,
              isPrimary: async () => (await getHaStatus()).sharedWrites,
              run: async () => { await service.runHaSyncNow(); },
              onError: (error) => console.error("[ha] scheduled replication failed:", error),
            });
          }
        } catch (error) {
          console.error("[ha] control listener/scheduler not started:", error);
        }
      })();
    }
    if (haStatus.enabled && !haShared) {
      console.error(`[ha] shared writers blocked on this node: role=${haStatus.role} reason=${haStatus.reason}`);
    }

    // Operations left "running" by the last process can never finish. Once per
    // start, here: from a module's top level it also ran whenever that module
    // was loaded again (each route compiled in dev, a second bundle layer) and
    // failed installs that were still going.
    const { markStaleOperationsAsError } = await import(
      "@/lib/server/modules/apps/stacks-repository"
    );
    if (haShared) await markStaleOperationsAsError().catch(() => undefined);

    // Before the first sign-in after a restore, or it would ask for a code no one can give.
    const { turnOffUnreadableTwoFactor } = await import("@/lib/server/modules/auth/restored-two-factor");
    if (haShared) await turnOffUnreadableTwoFactor();

    // Not awaited: Docker may answer slowly, and the server should still start.
    const { repairMissingComposeFiles } = await import("@/lib/server/modules/apps/compose-repair");
    if (haShared) void repairMissingComposeFiles().catch((error) => console.error("[apps] Compose repair failed:", error));

    // After an update run by an older updater (1.x): apply the system part it
    // left out, once, in the background. No-op when it is already in place.
    const { finishSystemUpdateIfNeeded } = await import("@/lib/server/modules/system/system-finish");
    if (haShared) void finishSystemUpdateIfNeeded().catch((error) => console.error("[update] System finish failed to start:", error));

    // Drives mounted at startup by an older version could stop the server from booting without them.
    const { repairStartupMounts } = await import("@/lib/server/modules/system/disk-service");
    if (haShared) void repairStartupMounts().catch((error) => console.error("[disks] Startup mount repair failed:", error));

    // Shared folders lose their bind mount and Samba at each reboot.
    const { restoreLocalFolderShares } = await import("@/lib/server/modules/files/local-sharing");
    if (haShared) void restoreLocalFolderShares().catch((error) => console.error("[files] Share restore failed:", error));

    const { recoverInterruptedBackup, refreshScheduledBackupService } = await import("@/lib/server/modules/system/backup-service");
    if (haShared) void recoverInterruptedBackup().catch((error) => console.error("[backup] Recovery of a cut-off backup failed:", error));
    if (haShared) void refreshScheduledBackupService().catch((error) => console.error("[backup] Schedule refresh failed:", error));

    const { startScheduledTaskRunner } = await import(
      "@/lib/server/modules/scheduled-tasks/runner"
    );
    if (haShared) startScheduledTaskRunner();

    const { startAppAutoUpdater } = await import("@/lib/server/modules/apps/auto-update");
    if (haShared) startAppAutoUpdater();

    const { startUsbPoller } = await import(
      "@/lib/server/modules/files/usb-storage"
    );
    startUsbPoller();

    // Mount reconciliation runs only at runtime; each tick checks current HA authority.
    const { startNetworkStorageWatcher } = await import("@/lib/server/modules/files/network-storage");
    startNetworkStorageWatcher();

    // No-op unless HOMEIO_AUTOHEAL is true — the service checks the flag and
    // logs which way it went, so a server that is not healing says so.
    const { startAppHealthService } = await import(
      "@/lib/server/modules/apps/health-service"
    );
    if (haShared) startAppHealthService();

    // Photos: a first scan of Pictures 30 s after start, then every 10 minutes.
    const { startPhotoLibrary } = await import("@/lib/server/modules/photos/library");
    if (haShared) startPhotoLibrary();
    // Faces and search: reads new photos every minute while it is turned on.
    const { startSmartWorker } = await import("@/lib/server/modules/photos/smart");
    if (haShared) startSmartWorker();

    // Daily check of the Let's Encrypt certificates for domains on this network.
    const { startCertificateRenewal } = await import("@/lib/server/modules/network/domains");
    if (haShared) startCertificateRenewal();

    // The homeio.me plan: tells the owner before and after it ends.
    const { startRemoteAccessChecks } = await import("@/lib/server/modules/remote-access/notices");
    if (haShared) startRemoteAccessChecks();

    // VPN: rebuilt if this version writes another config, names refreshed otherwise.
    const { ensureVpn } = await import("@/lib/server/modules/vpn/service");
    if (haShared) void ensureVpn();

    const { startStoreCatalogSync } = await import(
      "@/lib/server/modules/store/catalog-sync"
    );
    if (haShared) startStoreCatalogSync();

    const { startTelemetry } = await import(
      "@/lib/server/modules/telemetry/service"
    );
    if (haShared) startTelemetry();

    const { startMetricsHistory } = await import(
      "@/lib/server/modules/system/metrics-history"
    );
    startMetricsHistory();
  }
}
