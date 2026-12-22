"use client";

import type { RemoteAccessStatus } from "@/lib/shared/contracts/remote-access";
import { apiJson } from "@/modules/settings/components/sections/settings-api";
import { useQuery } from "@tanstack/react-query";

// Apart from its dialog: the desktop reads it too, and must not load Settings for it.
export const REMOTE_ACCESS_KEY = ["network", "remote-access"] as const;

/** Polls while the address is not answering yet, or while a plan is being chosen on homeio.me. */
export function useRemoteAccess(watch = false) {
  return useQuery({
    queryKey: REMOTE_ACCESS_KEY,
    queryFn: () => apiJson<RemoteAccessStatus>("/api/v1/settings/remote-access"),
    refetchInterval: (query) => {
      const data = query.state.data;
      return watch && data && !data.connected && (data.enabled || data.account?.status === "expired") ? 3000 : false;
    },
  });
}
