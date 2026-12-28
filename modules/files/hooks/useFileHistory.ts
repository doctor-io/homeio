"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "@/lib/shared/query-keys";
import type { FileHistory, FileHistoryPreferences, FileHistorySettings, FileVersionPreview } from "@/lib/shared/contracts/file-history";
import type { FileWriteResponse } from "@/lib/shared/contracts/files";

const ROOT = "/api/v1/files/history";
async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const result = await fetch(url, { cache: "no-store", ...init });
  const payload = await result.json().catch(() => ({}));
  if (!result.ok) throw new Error(payload.error ?? "Version history is unavailable.");
  return payload.data as T;
}
function url(path: string, id?: string) {
  const params = new URLSearchParams({ path });
  if (id) params.set("id", id);
  return `${ROOT}${id ? "/version" : ""}?${params}`;
}
function json(method: string, data: unknown): RequestInit {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) };
}
export function useFileHistoryPreferences() {
  return useQuery({ queryKey: queryKeys.fileHistoryPreferences, queryFn: () => call<FileHistoryPreferences>(ROOT + "/preferences"), retry: false, staleTime: 0, refetchOnWindowFocus: false });
}
export function useSaveFileHistoryPreferences() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { settings: FileHistorySettings; confirmed: boolean }) => call<FileHistoryPreferences>(ROOT + "/preferences", json("PUT", input)),
    onSuccess: async (data) => {
      client.removeQueries({ queryKey: ["files", "history", "version"] });
      client.setQueryData(queryKeys.fileHistoryPreferences, data);
      await client.invalidateQueries({ queryKey: ["files", "history", "file"] });
    },
  });
}
export function useFileHistory(path: string) {
  return useQuery({ queryKey: queryKeys.fileHistory(path), queryFn: () => call<FileHistory>(url(path)), retry: false, staleTime: 0, refetchOnWindowFocus: false });
}
export function useFileVersion(path: string, id: string) {
  return useQuery({ queryKey: queryKeys.fileVersion(path, id), queryFn: () => call<FileVersionPreview>(url(path, id)), enabled: Boolean(id), retry: false, staleTime: 0, gcTime: 0, refetchOnWindowFocus: false });
}
export function useRestoreFileVersion(path: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; expectedMtimeMs: number }) => call<FileWriteResponse>(ROOT + "/restore", json("POST", { path, ...input, confirmed: true })),
    onSettled: async () => {
      client.removeQueries({ queryKey: ["files", "history", "version", path] });
      await Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.fileHistory(path) }),
        client.invalidateQueries({ queryKey: queryKeys.fileHistoryPreferences }),
        client.invalidateQueries({ queryKey: queryKeys.fileContent(path) }),
        client.invalidateQueries({ queryKey: ["files", "list"] }),
      ]);
    },
  });
}
