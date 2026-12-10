"use client";

import { useQuery } from "@tanstack/react-query";
import type {
  CloudflareTunnelConfigPublic,
  CloudflareTunnelStatus,
} from "@/lib/shared/contracts/cloudflare-tunnel";
import type {
  SystemBackupListResponse,
  SystemSecuritySettings,
} from "@/lib/shared/contracts/system";
import type { TailscaleStatusPublic } from "@/lib/shared/contracts/tailscale";
import { queryKeys } from "@/lib/shared/query-keys";

/**
 * The states behind the quick settings tiles and the desktop widgets. Each
 * query uses the same key and the same unwrapped shape as the Settings screen
 * that owns it, so both read and refresh one cache entry.
 */
async function readData<T>(url: string): Promise<T> {
  const response = await fetch(url, { cache: "no-store" });
  const json = (await response.json().catch(() => ({}))) as { data?: T; error?: string };
  if (!response.ok || json.data === undefined) {
    throw new Error(json.error ?? `Request to ${url} failed`);
  }
  return json.data;
}

export function useTailscaleStatus() {
  return useQuery({
    queryKey: queryKeys.tailscaleStatus,
    queryFn: () => readData<TailscaleStatusPublic>("/api/v1/system/tailscale/status"),
    refetchInterval: 30_000,
  });
}

export function useTunnelState() {
  const config = useQuery({
    queryKey: queryKeys.cloudflareTunnelConfig,
    queryFn: () => readData<CloudflareTunnelConfigPublic>("/api/v1/settings/cloudflare-tunnel"),
  });
  const enabled = Boolean(config.data?.enabled);
  const status = useQuery({
    queryKey: queryKeys.cloudflareTunnelStatus,
    queryFn: () => readData<CloudflareTunnelStatus>("/api/v1/system/cloudflare-tunnel"),
    enabled,
    refetchInterval: enabled ? 30_000 : false,
  });
  return {
    enabled,
    running: Boolean(status.data?.running),
    domain: config.data?.domain ?? "",
  };
}

export function useSecurityState() {
  return useQuery({
    queryKey: queryKeys.systemSecurity,
    queryFn: () => readData<SystemSecuritySettings>("/api/v1/system/security"),
  });
}

export function useBackupsState() {
  return useQuery({
    queryKey: queryKeys.systemBackups,
    queryFn: () => readData<SystemBackupListResponse>("/api/v1/system/backups"),
    staleTime: 60_000,
  });
}

const DAY_INDEX: Record<string, number> = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
};

/** When the backup timer fires next, from the saved schedule. */
export function nextBackupAt(
  settings: SystemBackupListResponse["settings"] | undefined,
  now = new Date(),
): Date | null {
  if (!settings?.enabled) return null;
  const [hour, minute] = settings.time.split(":").map(Number);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null;

  const next = new Date(now);
  next.setHours(hour, minute, 0, 0);
  if (settings.frequency === "daily") {
    if (next <= now) next.setDate(next.getDate() + 1);
    return next;
  }

  const target = DAY_INDEX[String(settings.dayOfWeek).toLowerCase()] ?? 0;
  let days = (target - now.getDay() + 7) % 7;
  if (days === 0 && next <= now) days = 7;
  next.setDate(next.getDate() + days);
  return next;
}
