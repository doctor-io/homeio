"use client";

import { copyAndTell } from "@/lib/client/copy-text";
import type { InstalledApp, StoreAppSummary } from "@/lib/shared/contracts/apps";
import { appStatusView, type AppStatusView } from "@/modules/apps/lib/app-status";
import { appWebUrl, imageTag } from "@/modules/apps/components/store/store-model";
import { readCompose } from "@/modules/apps/components/store/custom-app-model";
import { useAppCompose } from "@/modules/apps/hooks/useAppCompose";
import { useInstalledApps } from "@/modules/apps/hooks/useInstalledApps";
import { useStoreCatalog } from "@/modules/apps/hooks/useStoreCatalog";
import { useSharedStoreActions } from "@/modules/apps/hooks/StoreActionsContext";
import { isStoreOperationActiveStatus } from "@/lib/shared/store-operations";
import { useMemo, useState } from "react";

export type AppWindowTab = "overview" | "settings" | "network" | "storage" | "logs";

export const APP_WINDOW_TABS: { id: AppWindowTab; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "settings", label: "Settings" },
  { id: "network", label: "Network and access" },
  { id: "storage", label: "Storage" },
  { id: "logs", label: "Logs" },
];

export type AppWindowData = {
  appId: string;
  name: string;
  logoUrl: string | null;
  subtitle: string;
  status: AppStatusView;
  installed: InstalledApp | null;
  summary: StoreAppSummary | null;
  containerName: string | null;
  stackName: string | null;
  port: number | null;
  openUrl: string | null;
  /** The address on the home network, without a saved override. */
  localUrl: string | null;
  updateAvailable: boolean;
  newVersion: string | null;
  folders: { host: string; container: string }[];
  /** An operation is running on this app. */
  busy: boolean;
  error: string | null;
  actions: {
    start: () => void;
    stop: () => void;
    restart: () => void;
    update: () => void;
    checkUpdates: () => void;
    copyLink: () => void;
    uninstall: () => void;
  };
};

/** Everything the app window shows, from the installed list, the catalog and the compose file. */
export function useAppWindowData(appId: string, fallbackName: string, onUninstall: () => void): AppWindowData {
  const installedQuery = useInstalledApps();
  const catalogQuery = useStoreCatalog({ installedOnly: true });
  const composeQuery = useAppCompose(appId, true, "installed");
  const { operationsByApp, startApp, stopApp, restartApp, updateApp, checkAppUpdates } = useSharedStoreActions();
  const [error, setError] = useState<string | null>(null);

  const installed = installedQuery.data?.find((app) => app.id === appId) ?? null;
  const summary = catalogQuery.data?.apps.find((app) => app.id === appId) ?? null;
  const operation = operationsByApp[appId];
  const busy = Boolean(
    (operation && isStoreOperationActiveStatus(operation.status)) ||
      (installed?.activeOperation && isStoreOperationActiveStatus(installed.activeOperation.status)),
  );
  const status = appStatusView(
    installed ?? { status: "unknown", condition: null, activeOperation: null },
  );

  const folders = useMemo(() => {
    const compose = composeQuery.data?.compose;
    if (!compose) return [];
    const reading = readCompose(compose);
    return reading.ok
      ? reading.state.volumes.filter((volume) => volume.container).map(({ host, container }) => ({ host, container }))
      : [];
  }, [composeQuery.data?.compose]);

  const port = installed?.webUiPort ?? summary?.webUiPort ?? null;
  const openUrl = summary || installed ? appWebUrl({ id: appId, webUiPort: port }, installed) : null;
  const localUrl = port && typeof window !== "undefined" ? `http://${window.location.hostname}:${port}` : null;
  const from = summary
    ? summary.sourceKind === "custom"
      ? "added by you"
      : `installed from the ${summary.sourceName} catalogue`
    : null;

  const run = (action: () => Promise<unknown>, failure: string) => {
    setError(null);
    action().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : failure));
  };

  return {
    appId,
    // The installed name is the app id unless someone renamed it; the catalogue's reads better.
    name: (installed && installed.name !== appId ? installed.name : null) ?? summary?.name ?? installed?.name ?? fallbackName,
    logoUrl: installed?.logoUrl ?? summary?.logoUrl ?? null,
    subtitle: [summary?.categories[0], summary?.installedImage ?? summary?.image, from].filter(Boolean).join(" · "),
    status,
    installed,
    summary,
    containerName: installed?.containerName ?? null,
    stackName: installed?.stackName ?? null,
    port,
    openUrl,
    localUrl,
    updateAvailable: Boolean(summary?.updateAvailable),
    newVersion: summary?.updateAvailable ? imageTag(summary.image) : null,
    folders,
    busy,
    error,
    actions: {
      start: () => run(() => startApp(appId), "The app didn’t start."),
      stop: () => run(() => stopApp(appId), "The app didn’t stop."),
      restart: () => run(() => restartApp(appId), "The app didn’t restart."),
      update: () => run(() => updateApp({ appId }), "The update didn’t start."),
      checkUpdates: () => run(() => checkAppUpdates(appId), "Couldn’t check for updates."),
      copyLink: () => {
        if (openUrl) void copyAndTell(openUrl);
      },
      uninstall: onUninstall,
    },
  };
}

