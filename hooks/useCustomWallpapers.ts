"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

const QUERY_KEY = ["settings", "wallpapers"] as const;

async function readError(response: Response, fallback: string) {
  const json = (await response.json().catch(() => null)) as { error?: string } | null;
  return new Error(json?.error ?? fallback);
}

/** Wallpapers people uploaded to this server, newest first, and how to add or remove one. */
export function useCustomWallpapers() {
  const queryClient = useQueryClient();
  const list = useQuery({
    queryKey: QUERY_KEY,
    queryFn: async () => {
      const response = await fetch("/api/v1/settings/wallpaper", { cache: "no-store" });
      if (!response.ok) throw await readError(response, "Couldn’t list the wallpapers");
      return ((await response.json()) as { data: { wallpapers: string[] } }).data.wallpapers;
    },
    staleTime: 60_000,
  });

  const upload = useMutation({
    mutationFn: async (file: File) => {
      const body = new FormData();
      body.set("file", file);
      const response = await fetch("/api/v1/settings/wallpaper", { method: "POST", body });
      if (!response.ok) throw await readError(response, "Couldn’t use that photo");
      return ((await response.json()) as { data: { src: string } }).data.src;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
  });

  const remove = useMutation({
    mutationFn: async (src: string) => {
      const response = await fetch(src, { method: "DELETE" });
      if (!response.ok && response.status !== 404) throw await readError(response, "Couldn’t remove that wallpaper");
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
  });

  return { wallpapers: list.data ?? [], upload, remove };
}
