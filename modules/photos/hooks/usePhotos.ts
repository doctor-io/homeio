"use client";

import type { PhotoAlbum, PhotoItem, PhotoLibraryStatus } from "@/lib/shared/contracts/photos";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

export type PhotoFilter = "all" | "favorites" | "videos";

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init });
  const body = (await response.json().catch(() => ({}))) as { data?: T; error?: string };
  if (!response.ok) throw new Error(body.error ?? "Photos could not be read.");
  return body.data as T;
}

const PAGE = 200;

export const photosKey = (filter: PhotoFilter, album: string | null, ids: string[] | null) => ["photos", "list", filter, album, ids?.join(",") ?? null] as const;

/** Newest first, 200 at a time; the next page starts before the last one's date. `ids` limits it to those (a map bubble). */
export function usePhotoList(filter: PhotoFilter, album: string | null = null, ids: string[] | null = null) {
  return useInfiniteQuery({
    queryKey: photosKey(filter, album, ids),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      json<PhotoItem[]>(
        `/api/v1/photos?limit=${PAGE}&filter=${filter}${album ? `&album=${encodeURIComponent(album)}` : ""}${ids ? `&ids=${ids.slice(0, 500).join(",")}` : ""}${pageParam ? `&before=${encodeURIComponent(pageParam)}` : ""}`,
      ),
    getNextPageParam: (last) => (last.length === PAGE ? last[last.length - 1]!.takenAt : null),
  });
}

export function useAlbums() {
  return useQuery({ queryKey: ["photos", "albums"], queryFn: () => json<PhotoAlbum[]>("/api/v1/photos/albums") });
}

/** The albums one photo is in, for the viewer. */
export function usePhotoAlbums(photoId: string) {
  return useQuery({ queryKey: ["photos", "of", photoId], queryFn: () => json<PhotoItem & { albums: { id: string; name: string }[] }>(`/api/v1/photos/${photoId}`).then((p) => p.albums) });
}

export function useCreateAlbum() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { name: string; photoIds?: string[] }) =>
      json<PhotoAlbum>("/api/v1/photos/albums", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["photos"] }),
  });
}

/** Rename, add or remove photos, or delete (the album only, never the photos). */
export function useEditAlbum() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...change }: { id: string; name?: string; add?: string[]; remove?: string[]; delete?: boolean }) =>
      change.delete
        ? json(`/api/v1/photos/albums/${id}`, { method: "DELETE" })
        : json(`/api/v1/photos/albums/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(change) }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["photos"] }),
  });
}

/** Counts and scan progress; polls while a scan runs, so new photos appear as they are read. */
export function usePhotoStatus() {
  return useQuery({
    queryKey: ["photos", "status"],
    queryFn: () => json<PhotoLibraryStatus>("/api/v1/photos/status"),
    refetchInterval: (query) => (query.state.data?.scanning ? 2500 : 60_000),
  });
}

export function useToggleFavorite() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (photo: PhotoItem) =>
      json<PhotoItem>(`/api/v1/photos/${photo.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ favorite: !photo.favorite }) }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["photos"] }),
  });
}

/** To the Files Trash, like deleting it in Files; the next scan takes it out of the library. */
export function useTrashPhoto() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (photo: PhotoItem) => {
      await json(`/api/v1/files/trash/move`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: photo.path }) });
      await fetch("/api/v1/photos/status", { method: "POST" });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["photos"] }),
  });
}

/** Into Pictures/Uploads, then a scan so they show at once. */
export function useUploadPhotos() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (files: File[]) => {
      await fetch("/api/v1/files/ops", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "create_folder", parentPath: "Pictures", name: "Uploads" }) });
      for (const file of files) {
        const form = new FormData();
        form.append("path", "Pictures/Uploads");
        form.append("file", file);
        const response = await fetch("/api/v1/files/upload", { method: "POST", body: form });
        if (!response.ok) throw new Error(`${file.name} could not be uploaded`);
      }
      await fetch("/api/v1/photos/status", { method: "POST" });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["photos"] }),
  });
}

export const thumbUrl = (photo: PhotoItem) => `/api/v1/photos/${photo.id}/thumb`;
export const previewUrl = (photo: PhotoItem) => `/api/v1/photos/${photo.id}/thumb?size=large`;
export const originalUrl = (photo: PhotoItem) => `/api/v1/files/asset?path=${encodeURIComponent(photo.path)}`;
