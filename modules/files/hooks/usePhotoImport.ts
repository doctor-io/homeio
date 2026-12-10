"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { PhotoImportStatus } from "@/lib/shared/contracts/usb";

async function call(drivePath: string, method: "GET" | "POST") {
  const response = await fetch(`/api/v1/files/usb/photos?path=${encodeURIComponent(drivePath)}`, { method, cache: "no-store" });
  const json = (await response.json().catch(() => ({}))) as { data?: PhotoImportStatus; error?: string };
  if (!response.ok || !json.data) throw new Error(json.error ?? "Couldn’t read the drive");
  return json.data;
}

/** "Import photos" on a USB drive: what is new, and a running import's progress. */
export function usePhotoImport(drivePath: string) {
  const client = useQueryClient();
  const key = ["files", "usb", "photos", drivePath] as const;
  const status = useQuery({
    queryKey: key,
    queryFn: () => call(drivePath, "GET"),
    refetchInterval: (query) => (query.state.data?.state === "running" ? 1_000 : false),
  });
  const start = useMutation({
    mutationFn: () => call(drivePath, "POST"),
    onSuccess: (data) => client.setQueryData(key, data),
  });
  return { status: status.data, error: status.error ?? start.error, start: () => start.mutate(), starting: start.isPending };
}
