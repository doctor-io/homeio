"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { DesktopLink, DesktopLinkInput } from "@/lib/shared/contracts/desktop-links";
import { queryKeys } from "@/lib/shared/query-keys";

const ENDPOINT = "/api/v1/settings/desktop-links";

async function request<T>(url: string, init: RequestInit, fallback: string): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init });
  const json = (await response.json().catch(() => null)) as { data?: T; error?: string } | null;
  if (!response.ok) throw new Error(json?.error ?? fallback);
  return json?.data as T;
}

const jsonInit = (method: string, body: DesktopLinkInput): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

/** Desktop tiles that only open an address, and how to add, edit or remove one. */
export function useDesktopLinks() {
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.desktopLinks });

  const list = useQuery({
    queryKey: queryKeys.desktopLinks,
    queryFn: () => request<DesktopLink[]>(ENDPOINT, {}, "Couldn’t read the links"),
    staleTime: 60_000,
  });

  const save = useMutation({
    mutationFn: ({ id, ...input }: DesktopLinkInput & { id?: string }) =>
      id
        ? request<DesktopLink>(`${ENDPOINT}/${encodeURIComponent(id)}`, jsonInit("PUT", input), "Couldn’t save the link")
        : request<DesktopLink>(ENDPOINT, jsonInit("POST", input), "Couldn’t add the link"),
    onSuccess: refresh,
  });

  const remove = useMutation({
    mutationFn: (id: string) =>
      request<{ id: string }>(`${ENDPOINT}/${encodeURIComponent(id)}`, { method: "DELETE" }, "Couldn’t remove the link"),
    onSuccess: refresh,
  });

  return { links: list.data ?? [], save, remove };
}
