"use client";

import { useQuery } from "@tanstack/react-query";
import type { HostProcessList } from "@/lib/shared/contracts/system";
import { queryKeys } from "@/lib/shared/query-keys";

async function fetchProcesses(): Promise<HostProcessList> {
  const response = await fetch("/api/v1/system/processes", { cache: "no-store" });
  if (!response.ok) throw new Error("Couldn’t read the processes.");
  return ((await response.json()) as { data: HostProcessList }).data;
}

/** Polls fast while the System list is on screen, slowly otherwise (only its count shows). */
export function useHostProcesses(visible: boolean) {
  return useQuery({
    queryKey: queryKeys.hostProcesses,
    queryFn: fetchProcesses,
    refetchInterval: visible ? 5_000 : 30_000,
  });
}
