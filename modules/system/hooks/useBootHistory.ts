"use client";

import { useQuery } from "@tanstack/react-query";
import type { BootHistorySnapshot } from "@/lib/shared/contracts/system";
import { queryKeys } from "@/lib/shared/query-keys";

export function useBootHistory() {
  return useQuery({
    queryKey: queryKeys.bootHistory,
    queryFn: async ({ signal }): Promise<BootHistorySnapshot> => {
      const response = await fetch("/api/v1/system/boot-history", { cache: "no-store", signal });
      if (!response.ok) throw new Error("Couldn’t read boot history.");
      return ((await response.json()) as { data: BootHistorySnapshot }).data;
    },
    staleTime: 30_000,
    refetchInterval: 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
}
