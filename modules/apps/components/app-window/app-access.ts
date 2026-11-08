"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CloudflareTunnelAppExposure, CloudflareTunnelExposureSaveRequest } from "@/lib/shared/contracts/cloudflare-tunnel";
import { queryKeys } from "@/lib/shared/query-keys";
import { useTailscaleStatus, useTunnelState } from "@/modules/system/hooks/useQuickStatus";

// Same key and unwrapped shape as Settings › Integrations, so both share one cache entry.
async function fetchExposures(): Promise<CloudflareTunnelAppExposure[]> {
  const response = await fetch("/api/v1/settings/cloudflare-tunnel/exposures", { cache: "no-store" });
  const json = (await response.json().catch(() => ({}))) as { data?: CloudflareTunnelAppExposure[]; error?: string };
  if (!response.ok || !json.data) throw new Error(json.error ?? "Couldn’t read the public addresses");
  return json.data;
}

async function saveExposure(payload: CloudflareTunnelExposureSaveRequest) {
  const response = await fetch("/api/v1/settings/cloudflare-tunnel/exposures", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const json = (await response.json().catch(() => ({}))) as { data?: CloudflareTunnelAppExposure; error?: string };
  if (!response.ok || !json.data) throw new Error(json.error ?? "Couldn’t change the public address");
  return json.data;
}

/** Every app's public address through the tunnel; read only while the tunnel runs. */
export function useTunnelExposures(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.cloudflareTunnelExposures,
    queryFn: fetchExposures,
    enabled,
  });
}

export type AppRoute = {
  id: "home" | "tailscale" | "public";
  name: string;
  who: string;
  url: string | null;
  on: boolean;
  /** Whether the switch does something here, or only shows the state. */
  canToggle: boolean;
  note: string;
  noteTone: "ok" | "muted" | "warn";
};

/**
 * The three ways to reach an app from the "Network and access" board: the
 * home network, Tailscale and a public address through the Cloudflare tunnel.
 * Only the public address has a switch of its own today; the other two show
 * what is true.
 */
export function useAppAccess(app: { appId: string; port: number | null; localUrl: string | null }) {
  const queryClient = useQueryClient();
  const tailscale = useTailscaleStatus();
  const tunnel = useTunnelState();
  const tunnelReady = tunnel.enabled && tunnel.running;
  const exposures = useTunnelExposures(tunnelReady);
  const exposure = exposures.data?.find((entry) => entry.appId === app.appId) ?? null;
  const save = useMutation({
    mutationFn: saveExposure,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.cloudflareTunnelExposures });
      void queryClient.invalidateQueries({ queryKey: queryKeys.installedApps });
    },
  });

  const tailnetHost = tailscale.data?.dnsName?.replace(/\.$/, "") ?? null;
  const tailscaleOn = Boolean(tailscale.data?.connected && tailnetHost);

  const routes: AppRoute[] = [
    {
      id: "home",
      name: "Home network",
      who: "Anyone on your Wi-Fi",
      url: app.localUrl,
      on: Boolean(app.port),
      canToggle: false,
      note: app.port ? `Port ${app.port} open on the LAN` : "This app has no web page",
      noteTone: app.port ? "muted" : "warn",
    },
    {
      id: "tailscale",
      name: "Tailscale",
      who: "Only your devices",
      url: tailscaleOn && app.port ? `http://${tailnetHost}:${app.port}` : null,
      on: tailscaleOn && Boolean(app.port),
      canToggle: false,
      note: tailscaleOn ? `On your tailnet as ${tailscale.data?.hostname ?? tailnetHost}` : "Turn on Tailscale in Settings",
      noteTone: tailscaleOn ? "muted" : "warn",
    },
    {
      id: "public",
      name: "Public address",
      who: "From anywhere on the internet",
      url: exposure?.publicUrl ?? null,
      on: Boolean(exposure?.exposed),
      canToggle: tunnelReady && Boolean(exposure) && app.port !== null,
      note: !tunnel.enabled
        ? "Set up the Cloudflare tunnel in Settings"
        : !tunnel.running
          ? "The Cloudflare tunnel isn’t running"
          : exposure?.exposed
            ? "Through the Cloudflare tunnel"
            : "Off",
      noteTone: !tunnelReady ? "warn" : exposure?.exposed ? "ok" : "muted",
    },
  ];

  return {
    routes,
    exposure,
    domain: tunnel.domain,
    tunnelReady,
    saving: save.isPending,
    saveError: save.error instanceof Error ? save.error.message : null,
    setPublic: (exposed: boolean, subdomain?: string) =>
      save.mutate({ appId: app.appId, exposed, subdomain: subdomain ?? exposure?.subdomain }),
    /** Who may open it and how fast; kept as is when the address is off. */
    setProtection: (change: Pick<CloudflareTunnelExposureSaveRequest, "access" | "rateLimit">) =>
      save.mutate({ appId: app.appId, exposed: Boolean(exposure?.exposed), subdomain: exposure?.subdomain, ...change }),
  };
}
