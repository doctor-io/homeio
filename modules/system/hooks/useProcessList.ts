"use client";

import { useQuery } from "@tanstack/react-query";
import type { ProcessListResponse } from "@/lib/shared/contracts/processes";
import { queryKeys } from "@/lib/shared/query-keys";

async function fetchProcessList(): Promise<ProcessListResponse> {
  const response = await fetch("/api/v1/system/processes", { cache: "no-store" });

  if (!response.ok) {
    throw new Error(`Failed to load processes (${response.status})`);
  }

  const json = (await response.json()) as { data: ProcessListResponse };
  return json.data;
}

/** Every process with its CPU and memory, polled every 3 s while it is on screen. */
export function useProcessList(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.systemProcesses,
    queryFn: fetchProcessList,
    enabled,
    refetchInterval: enabled ? 3_000 : false,
    refetchOnWindowFocus: false,
  });
}
