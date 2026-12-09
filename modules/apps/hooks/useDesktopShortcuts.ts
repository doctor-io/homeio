"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  DesktopShortcut,
  DesktopShortcutInput,
} from "@/lib/shared/contracts/shortcuts";
import { queryKeys } from "@/lib/shared/query-keys";

async function readError(response: Response, fallback: string) {
  const json = (await response.json().catch(() => null)) as { error?: string } | null;
  return new Error(json?.error ?? `${fallback} (${response.status})`);
}

async function fetchShortcuts() {
  const response = await fetch("/api/v1/shortcuts", { cache: "no-store" });
  if (!response.ok) throw await readError(response, "Failed to load shortcuts");
  const json = (await response.json()) as { data: DesktopShortcut[] };
  return json.data;
}

async function saveShortcut(input: DesktopShortcutInput & { id?: string }) {
  const { id, ...body } = input;
  const response = await fetch(
    id ? `/api/v1/shortcuts/${encodeURIComponent(id)}` : "/api/v1/shortcuts",
    {
      method: id ? "PUT" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
  if (!response.ok) throw await readError(response, "Failed to save shortcut");
  const json = (await response.json()) as { data: DesktopShortcut };
  return json.data;
}

async function removeShortcut(id: string) {
  const response = await fetch(`/api/v1/shortcuts/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  if (!response.ok) throw await readError(response, "Failed to remove shortcut");
}

export function useDesktopShortcuts() {
  return useQuery({
    queryKey: queryKeys.desktopShortcuts,
    queryFn: fetchShortcuts,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    placeholderData: (previousData) => previousData,
  });
}

/** Add a shortcut, or replace one when an id is given. */
export function useSaveDesktopShortcut() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: saveShortcut,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.desktopShortcuts }),
  });
}

export function useRemoveDesktopShortcut() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: removeShortcut,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.desktopShortcuts }),
  });
}
