"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "@/lib/shared/query-keys";
import type { HostServiceActionRequest, HostServiceDetail, HostServiceLogs, HostServicesSnapshot } from "@/lib/shared/contracts/system-services";
import { useElevation } from "@/modules/auth/elevation/elevation-provider";
import { throwIfElevationRequired } from "@/modules/auth/elevation/elevation-error";

const root = "/api/v1/system/services";
const options = { staleTime: 15_000, refetchInterval: 15_000, retry: false, refetchOnWindowFocus: false } as const;

async function read<T>(url: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, { cache: "no-store", signal });
  if (!response.ok) throw new Error("Could not read system services. Try refreshing.");
  return ((await response.json()) as { data: T }).data;
}

export function useHostServices() {
  return useQuery({ ...options, queryKey: queryKeys.hostServices, queryFn: ({ signal }) => read<HostServicesSnapshot>(root, signal) });
}

export function useHostServiceDetail(unit: string) {
  return useQuery({ ...options, enabled: Boolean(unit), queryKey: queryKeys.hostServiceDetail(unit), queryFn: ({ signal }) => read<HostServiceDetail>(`${root}/detail?unit=${encodeURIComponent(unit)}`, signal) });
}

export function useHostServiceLogs(unit: string, enabled: boolean) {
  return useQuery({ ...options, enabled: Boolean(unit) && enabled, queryKey: queryKeys.hostServiceLogs(unit), queryFn: ({ signal }) => read<HostServiceLogs>(`${root}/logs?unit=${encodeURIComponent(unit)}`, signal) });
}

export function useHostServiceAction() {
  const { runElevated } = useElevation();
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: HostServiceActionRequest) => runElevated(async () => {
      const response = await fetch(`${root}/action`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
      });
      if (!response.ok) {
        const payload = await throwIfElevationRequired(response);
        throw new Error(payload.error ?? "Could not confirm the service action.");
      }
    }),
    onSettled: async () => {
      await client.invalidateQueries({ queryKey: queryKeys.hostServices });
    },
  });
}
