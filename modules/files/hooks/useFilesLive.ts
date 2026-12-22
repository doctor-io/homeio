"use client";

import type { TrashSummaryResponse } from "@/lib/shared/contracts/files";
import type { UsbSseEvent } from "@/lib/shared/contracts/usb";
import { queryKeys } from "@/lib/shared/query-keys";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { usePageVisible } from "@/hooks/usePageVisible";

const TRASH = "Trash";

function isInTrash(path: string) {
  return path === TRASH || path.startsWith(`${TRASH}/`);
}

/** Refreshes what shows a folder after it changed on disk. */
export function invalidateFolder(queryClient: QueryClient, path: string) {
  // Every variant of the listing (hidden files shown or not).
  void queryClient.invalidateQueries({ queryKey: ["files", "list", path] });
  // A favorite renamed, moved or trashed there drops out of the sidebar, or comes back.
  void queryClient.invalidateQueries({ queryKey: queryKeys.filesFavorites });
  if (isInTrash(path)) {
    void queryClient.invalidateQueries({ queryKey: queryKeys.trashSummary });
  }
}

async function fetchTrashSummary(): Promise<TrashSummaryResponse> {
  const response = await fetch("/api/v1/files/trash/summary", { cache: "no-store" });
  if (!response.ok) throw new Error("Unable to read Trash");
  const body = (await response.json()) as { data: TrashSummaryResponse };
  return body.data;
}

/** Item count and size of the Trash, kept live by `useFolderWatch`. */
export function useTrashSummary() {
  return useQuery({
    queryKey: queryKeys.trashSummary,
    queryFn: fetchTrashSummary,
    staleTime: 30_000,
  });
}

const USB_EVENTS: UsbSseEvent["type"][] = [
  "usb.connected",
  "usb.disconnected",
  "usb.mounted",
  "usb.unmounted",
];

/**
 * Keeps the listed folders live: the server watches them and says when their
 * children change, and their listings refetch. The same stream carries the
 * USB drive events. One stream per Files window, reopened when the folders
 * change: plain HTTP/1.1 allows six connections per host, so the Files window
 * must not hold more than this one.
 */
export function useFolderWatch(paths: readonly string[], enabled = true) {
  const queryClient = useQueryClient();
  const visible = usePageVisible();
  const missedRef = useRef(false);
  // A stable key, so a new array with the same folders keeps the stream.
  const key = [...new Set(paths)].sort().join("\n");

  useEffect(() => {
    if (!enabled || typeof EventSource === "undefined") return;
    if (!visible) {
      missedRef.current = true;
      return;
    }
    const folders = key.split("\n");
    const query = new URLSearchParams(folders.map((path) => ["path", path]));
    const source = new EventSource(`/api/v1/files/watch/stream?${query}`);

    const onChanged = (event: MessageEvent<string>) => {
      try {
        const { path } = JSON.parse(event.data) as { path: string };
        invalidateFolder(queryClient, path);
      } catch {
        // Malformed event: ignore it, the next one will do.
      }
    };
    // After a dropped connection or a hidden tab, catch up on what changed meanwhile.
    let opened = false;
    const onOpen = () => {
      if (opened || missedRef.current) {
        for (const path of folders) invalidateFolder(queryClient, path);
        onUsb();
      }
      opened = true;
      missedRef.current = false;
    };

    const onUsb = () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.usbDrives });
    };

    source.addEventListener("files.changed", onChanged);
    source.addEventListener("open", onOpen);
    for (const type of USB_EVENTS) source.addEventListener(type, onUsb);
    return () => {
      source.removeEventListener("files.changed", onChanged);
      source.removeEventListener("open", onOpen);
      for (const type of USB_EVENTS) source.removeEventListener(type, onUsb);
      source.close();
    };
  }, [enabled, key, queryClient, visible]);
}
