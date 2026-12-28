"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "@/lib/shared/query-keys";
import type { StorageAnalysisJob } from "@/lib/shared/contracts/storage-analysis";

const URL = "/api/v1/system/storage-analysis";
const key = queryKeys.storageAnalysis;

async function requestAnalysis(init?: RequestInit, suffix = ""): Promise<StorageAnalysisJob | null> {
  const response = await fetch(URL + suffix, { cache: "no-store", ...init });
  const json = await response.json();
  if (!response.ok) throw new Error(typeof json.error === "string" ? json.error : "Storage analysis is unavailable.");
  return json.data;
}

export function useStorageAnalysis(enabled: boolean) {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => requestAnalysis({ signal }),
    enabled,
    retry: false,
    refetchInterval: ({ state }) =>
      state.data?.status === "running" || state.data?.status === "cancelling" ? 750 : false,
    gcTime: 0,
  });
  const update = async (job: StorageAnalysisJob | null) => {
    await client.cancelQueries({ queryKey: key });
    client.setQueryData(key, job);
  };
  const start = useMutation({
    mutationFn: (path: string[]) => requestAnalysis({
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path }),
    }),
    onSuccess: update,
  });
  const cancel = useMutation({
    mutationFn: (id: string) => requestAnalysis({ method: "DELETE" }, `?id=${encodeURIComponent(id)}`),
    onSuccess: update,
  });
  return {
    ...query, job: query.data ?? null,
    start: (path: string[]) => { cancel.reset(); start.mutate(path); },
    cancel: (id: string) => { start.reset(); cancel.mutate(id); },
    pending: start.isPending || cancel.isPending,
    actionError: start.error ?? cancel.error,
  };
}
