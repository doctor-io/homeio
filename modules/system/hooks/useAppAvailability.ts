import { useQuery } from "@tanstack/react-query";
import { queryKeys } from "@/lib/shared/query-keys";
import type { AppAvailability } from "@/lib/shared/contracts/app-availability";

export function useAppAvailability(appId: string) {
  return useQuery({
    queryKey: queryKeys.appAvailability(appId),
    queryFn: async (): Promise<AppAvailability> => {
      const response = await fetch(`/api/v1/apps/${encodeURIComponent(appId)}/availability`, { cache: "no-store" });
      if (!response.ok) throw new Error("Could not load availability history");
      return ((await response.json()) as { data: AppAvailability }).data;
    },
    refetchInterval: 60_000,
    staleTime: 60_000,
  });
}
