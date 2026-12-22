"use client";

import type { PhotoAlbum, PhotoItem, PhotoLibraryStatus, PhotoPerson, PhotoSmartStatus } from "@/lib/shared/contracts/photos";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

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
  const queryClient = useQueryClient();
  const status = useQuery({
    queryKey: ["photos", "status"],
    queryFn: () => json<PhotoLibraryStatus>("/api/v1/photos/status"),
    refetchInterval: (query) => (query.state.data?.scanning ? 2500 : 60_000),
  });
  // The lists were read before the scan found anything: re-read them when the library grows or shrinks.
  const count = status.data ? status.data.photos + status.data.videos : undefined;
  const seen = useRef(count);
  useEffect(() => {
    if (count === undefined || count === seen.current) return;
    const first = seen.current === undefined;
    seen.current = count;
    if (!first) void queryClient.invalidateQueries({ queryKey: ["photos", "list"] });
  }, [count, queryClient]);
  return status;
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

/** Faces and search: polls while the model downloads or reads photos. */
export function useSmart() {
  return useQuery({
    queryKey: ["photos", "smart"],
    queryFn: () => json<PhotoSmartStatus>("/api/v1/photos/smart"),
    refetchInterval: (query) => {
      const s = query.state.data;
      return s?.enabled && (s.model !== "ready" || s.working || s.done < s.total) ? 4000 : 60_000;
    },
  });
}

export function useSetSmart() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (enabled: boolean) => json<PhotoSmartStatus>("/api/v1/photos/smart", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled }) }),
    onSuccess: (data) => queryClient.setQueryData(["photos", "smart"], data),
  });
}

export function usePeople(showHidden: boolean, poll: boolean) {
  return useQuery({ queryKey: ["photos", "people", showHidden], queryFn: () => json<PhotoPerson[]>(`/api/v1/photos/people${showHidden ? "?hidden=1" : ""}`), refetchInterval: poll ? 8000 : false });
}

export function usePersonPhotos(personId: string | null) {
  return useQuery({ queryKey: ["photos", "person", personId], queryFn: () => json<PhotoItem[]>(`/api/v1/photos/people/${personId}`), enabled: Boolean(personId) });
}

export function useEditPerson() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...change }: { id: string; name?: string; hidden?: boolean }) =>
      json(`/api/v1/photos/people/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(change) }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["photos"] }),
  });
}

export function usePhotoSearch(query: string) {
  return useQuery({ queryKey: ["photos", "search", query], queryFn: () => json<PhotoItem[]>(`/api/v1/photos/search?q=${encodeURIComponent(query)}`), enabled: query.trim().length > 0 });
}

/** People in one photo (faces found by the model), for the viewer. */
export function usePeopleIn(photoId: string) {
  return useQuery({
    queryKey: ["photos", "of", photoId, "people"],
    queryFn: () => json<PhotoItem & { people: { faceId: string; personId: string | null; name: string | null }[] }>(`/api/v1/photos/${photoId}`).then((p) => p.people),
  });
}

export const faceUrl = (faceId: string) => `/api/v1/photos/faces/${faceId}/thumb`;

// The size is in the address so that a photo edited in place is not shown from the browser's cache.
export const thumbUrl = (photo: PhotoItem) => `/api/v1/photos/${photo.id}/thumb?v=${photo.sizeBytes}`;
export const previewUrl = (photo: PhotoItem) => `/api/v1/photos/${photo.id}/thumb?size=large&v=${photo.sizeBytes}`;
export const originalUrl = (photo: PhotoItem) => `/api/v1/files/asset?path=${encodeURIComponent(photo.path)}`;
