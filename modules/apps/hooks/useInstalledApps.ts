"use client";

import { useQuery } from "@tanstack/react-query";
import type { InstalledApp } from "@/lib/shared/contracts/apps";
import { queryKeys } from "@/lib/shared/query-keys";

type InstalledAppsResponse = {
  data: InstalledApp[];
};

const STATUS_VERIFY_POLL_INTERVAL_MS = 5_000;
const STATUS_VERIFY_WINDOW_MS = 30_000;
// Health checks and changes made outside Homeio never trigger a refetch, so keep a slow poll.
const STATUS_BACKGROUND_POLL_MS = 30_000;

/** Poll fast while an app is settling (just changed, starting, restarting), slowly otherwise. */
export function installedAppsPollInterval(apps: InstalledApp[] | undefined, now = Date.now()) {
  // Keep polling with no apps: a backup-computer copy/switch can bring
  // installed apps to this computer without any local install action.
  if (!apps || apps.length === 0) return STATUS_BACKGROUND_POLL_MS;
  const settling = apps.some((app) => {
    const condition = app.condition?.condition;
    if (condition === "starting" || condition === "restarting") return true;
    if (app.status === "running") return false;
    const updatedAtMs = Date.parse(app.updatedAt);
    return Number.isFinite(updatedAtMs) && now - updatedAtMs <= STATUS_VERIFY_WINDOW_MS;
  });
  return settling ? STATUS_VERIFY_POLL_INTERVAL_MS : STATUS_BACKGROUND_POLL_MS;
}

async function fetchInstalledApps() {
  const response = await fetch("/api/v1/apps", {
    cache: "no-store",
  });

  if (!response.ok) {
    throw new Error(`Failed to fetch apps (${response.status})`);
  }

  const json = (await response.json()) as InstalledAppsResponse;
  return json.data;
}

export function useInstalledApps() {
  return useQuery({
    queryKey: queryKeys.installedApps,
    queryFn: fetchInstalledApps,
    staleTime: 5_000,
    refetchOnMount: true,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    refetchInterval: (query) => installedAppsPollInterval(query.state.data),
  });
}
