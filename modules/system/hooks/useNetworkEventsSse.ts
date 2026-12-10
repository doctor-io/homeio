"use client";

import { queryKeys } from "@/lib/shared/query-keys";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { usePowerActionActive } from "@/modules/system/hooks/usePowerActionActive";

type ConnectionStatus = "connecting" | "connected" | "disconnected";
type ParsedNetworkEvent = {
  connected: boolean | null;
  iface: string | null;
  ssid: string | null;
  state: string | null;
  reason: string | null;
};

const INVALIDATION_DEBOUNCE_MS = 600;
const INVALIDATION_COOLDOWN_MS = 4_000;

function parseNetworkEventPayload(data: string): ParsedNetworkEvent | null {
  try {
    const parsed = JSON.parse(data) as Partial<{
      connected: unknown;
      iface: unknown;
      ssid: unknown;
      state: unknown;
      reason: unknown;
    }>;

    return {
      connected:
        typeof parsed.connected === "boolean" ? parsed.connected : null,
      iface: typeof parsed.iface === "string" ? parsed.iface : null,
      ssid: typeof parsed.ssid === "string" ? parsed.ssid : null,
      state: typeof parsed.state === "string" ? parsed.state : null,
      reason: typeof parsed.reason === "string" ? parsed.reason : null,
    };
  } catch {
    return null;
  }
}

function networkEventSignature(
  type: string,
  payload: ParsedNetworkEvent | null,
) {
  if (!payload) {
    return `${type}:unknown`;
  }

  return [
    type,
    payload.connected === null ? "?" : String(payload.connected),
    payload.iface ?? "",
    payload.ssid ?? "",
    payload.state ?? "",
    payload.reason ?? "",
  ].join("|");
}

export function useNetworkEventsSse(enabled = true) {
  const queryClient = useQueryClient();
  const isPowerActionActive = usePowerActionActive();
  const [status, setStatus] = useState<ConnectionStatus>(
    enabled && !isPowerActionActive ? "connecting" : "disconnected",
  );

  useEffect(() => {
    if (!enabled || isPowerActionActive) {
      setStatus("disconnected");
      return;
    }

    const source = new EventSource("/api/v1/network/events/stream");
    let refreshTimeout: ReturnType<typeof setTimeout> | null = null;
    let refreshQueued = false;
    let queuedNeedsNetworks = false;
    let lastInvalidateAt = 0;
    const lastSignatures = new Map<string, string>();

    source.onopen = () => {
      setStatus("connected");
    };

    const refreshCachedQueries = (needsNetworks: boolean) => {
      const invalidations = [
        queryClient.invalidateQueries({
          queryKey: queryKeys.networkStatus,
        }),
      ];
      if (needsNetworks) {
        invalidations.push(
          queryClient.invalidateQueries({
            queryKey: queryKeys.networkNetworks,
          }),
        );
      }
      void Promise.all(invalidations);
    };

    const flushRefresh = () => {
      const now = Date.now();
      const elapsedMs = now - lastInvalidateAt;
      if (elapsedMs < INVALIDATION_COOLDOWN_MS) {
        const waitMs = INVALIDATION_COOLDOWN_MS - elapsedMs;
        refreshTimeout = setTimeout(flushRefresh, waitMs);
        return;
      }

      const needsNetworks = queuedNeedsNetworks;
      queuedNeedsNetworks = false;
      refreshQueued = false;
      refreshTimeout = null;
      lastInvalidateAt = now;
      refreshCachedQueries(needsNetworks);
    };

    const scheduleRefresh = (needsNetworks: boolean) => {
      queuedNeedsNetworks = queuedNeedsNetworks || needsNetworks;
      if (refreshQueued) return;
      refreshQueued = true;
      refreshTimeout = setTimeout(flushRefresh, INVALIDATION_DEBOUNCE_MS);
    };

    // NetworkManager repeats the same state; only a change is worth a refetch.
    const onNetworkEvent = (event: MessageEvent) => {
      const signature = networkEventSignature(event.type, parseNetworkEventPayload(event.data));
      if (lastSignatures.get(event.type) === signature) return;
      lastSignatures.set(event.type, signature);
      scheduleRefresh(true);
    };

    const onError = () => setStatus("disconnected");

    source.addEventListener("network.connection.changed", onNetworkEvent);
    source.addEventListener("network.device.state.changed", onNetworkEvent);
    source.addEventListener("error", onError);

    return () => {
      if (refreshTimeout !== null) {
        clearTimeout(refreshTimeout);
      }
      source.removeEventListener("network.connection.changed", onNetworkEvent);
      source.removeEventListener("network.device.state.changed", onNetworkEvent);
      source.removeEventListener("error", onError);
      source.close();

      setStatus("disconnected");
    };
  }, [enabled, isPowerActionActive, queryClient]);

  return {
    status,
  };
}
