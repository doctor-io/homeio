"use client";

import { Loader2, Star } from "@/components/icons/platform-icons";
import { CheckmarkCircle24Filled, Circle24Regular, MoreHorizontal24Filled } from "@fluentui/react-icons";
import { haptic } from "@/lib/client/native";
import { cn } from "@/lib/utils";
import { buildAssetUrl } from "@/modules/files/hooks/files-api";
import {
  getFileIcon,
  getLargeFileIcon,
  type FileEntry,
} from "@/modules/files/components/file-manager-presenters";
import React, { useEffect, useRef, useState } from "react";
import type { MouseEvent } from "react";

const IMAGE_EXTS = new Set(["jpg", "jpeg", "png", "gif", "webp", "bmp"]);
const VIRTUAL_BATCH = 100;

function useVirtualLimit(total: number): [number, React.RefObject<HTMLDivElement | null>] {
  const [limit, setLimit] = useState(VIRTUAL_BATCH);
  const sentinelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setLimit(VIRTUAL_BATCH);
  }, [total]);

  useEffect(() => {
    if (limit >= total) return;
    const el = sentinelRef.current;
    if (!el) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setLimit((prev) => Math.min(prev + VIRTUAL_BATCH, total));
        }
      },
      { rootMargin: "200px" },
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [limit, total]);

  return [limit, sentinelRef];
}

export function LoadMoreBanner({
  shown,
  total,
  onLoadMore,
}: {
  shown: number;
  total: number;
  onLoadMore: () => void;
}) {
  return (
    <div className="mt-4 flex items-center justify-center gap-3 py-2">
      <span className="text-xs text-muted-foreground">
        Showing {shown} of {total} results
      </span>
      <button
        onClick={onLoadMore}
        className="rounded-lg bg-background/50 px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-background/70"
      >
        Load more
      </button>
    </div>
  );
}

function GridThumbnail({ entry }: { entry: FileEntry }) {
  const [status, setStatus] = useState<"loading" | "loaded" | "error">("loading");
  const src = buildAssetUrl(entry.path);

  return (
    <div className="relative size-14">
      <div
        className={cn(
          "absolute inset-0 flex items-center justify-center transition-opacity duration-150",
          status === "loaded" ? "pointer-events-none opacity-0" : "opacity-100",
        )}
      >
        {getLargeFileIcon(entry)}
      </div>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt={entry.name}
        onLoad={() => setStatus("loaded")}
        onError={() => setStatus("error")}
        className={cn(
          "size-14 rounded-lg object-cover transition-opacity duration-150",
          status === "loaded" ? "opacity-100" : "opacity-0",
        )}
        loading="lazy"
      />
    </div>
  );
}


const TOUCH_QUERY = "(width < 48rem), (pointer: coarse) and (hover: none)";
const LONG_PRESS_MS = 500;

/** Long press opens the entry's menu on touch, as iOS Safari sends no contextmenu. */
function useLongPress(onLongPress: (event: MouseEvent, entry: FileEntry) => void) {
  const press = useRef<{ timer: number; x: number; y: number; fired: boolean } | null>(null);
  const clear = () => {
    if (press.current) window.clearTimeout(press.current.timer);
  };
  useEffect(() => clear, []);
  return (entry: FileEntry) => ({
    onTouchStart: (event: React.TouchEvent) => {
      clear();
      const touch = event.touches[0];
      if (!touch || event.touches.length > 1) return;
      const state = { x: touch.clientX, y: touch.clientY, fired: false, timer: 0 };
      state.timer = window.setTimeout(() => {
        state.fired = true;
        haptic("medium");
        const synthetic = { clientX: state.x, clientY: state.y, preventDefault() {}, stopPropagation() {} } as unknown as MouseEvent;
        onLongPress(synthetic, entry);
      }, LONG_PRESS_MS);
      press.current = state;
    },
    onTouchMove: (event: React.TouchEvent) => {
      const touch = event.touches[0];
      if (press.current && touch && Math.hypot(touch.clientX - press.current.x, touch.clientY - press.current.y) > 10) clear();
    },
    onTouchEnd: (event: React.TouchEvent) => {
      clear();
      if (press.current?.fired) event.preventDefault();
    },
    onTouchCancel: clear,
    consumeLongPress: () => {
      const fired = press.current?.fired ?? false;
      if (fired) press.current = null;
      return fired;
    },
  });
}

function SelectionMark({ selected, className }: { selected: boolean; className?: string }) {
  return selected ? (
    <CheckmarkCircle24Filled aria-hidden="true" className={cn("files-select-mark text-primary", className)} />
  ) : (
    <Circle24Regular aria-hidden="true" className={cn("files-select-mark text-muted-foreground/60", className)} />
  );
}

function entryMeta(entry: FileEntry) {
  return [entry.type === "folder" ? null : entry.size, entry.modified].filter(Boolean).join(" · ");
}

function entryLocation(path: string) {
  const separator = path.lastIndexOf("/");
  return separator > 0 ? path.slice(0, separator) : "/";
}

export function FileGrid({
  entries,
  pendingEntryPath,
  selectedFiles,
  selecting,
  showLocation,
  onEntryClick,
  onEntryContextMenu,
  onToggleSelection,
  onOpenEntry,
}: {
  entries: FileEntry[];
  pendingEntryPath: string | null;
  selectedFiles: Set<string>;
  selecting: boolean;
  showLocation: boolean;
  onEntryClick: (event: MouseEvent, entry: FileEntry) => void;
  onEntryContextMenu: (event: MouseEvent, entry: FileEntry) => void;
  onToggleSelection: (entry: FileEntry) => void;
  onOpenEntry: (entry: FileEntry) => void;
}) {
  const [limit, sentinelRef] = useVirtualLimit(entries.length);
  const visible = entries.slice(0, limit);
  const longPress = useLongPress(onEntryContextMenu);

  return (
    <>
      <div className="files-grid grid grid-cols-4 gap-3 lg:grid-cols-5 handheld:grid-cols-[repeat(auto-fill,minmax(6.25rem,1fr))] handheld:gap-x-1 handheld:gap-y-2">
        {visible.map((entry) => {
          const isImage = entry.type === "file" && IMAGE_EXTS.has((entry.ext ?? "").toLowerCase());
          const isSelected = selectedFiles.has(entry.path);
          const { consumeLongPress, ...touch } = longPress(entry);
          return (
            <div key={entry.path} className="files-grid-item relative min-w-0">
            <button
              aria-label={showLocation ? `${entry.name}, ${entryLocation(entry.path)}` : entry.name}
              aria-pressed={selecting ? isSelected : undefined}
              title={showLocation ? entry.path : entry.name}
              {...touch}
              onClick={(event) => { if (consumeLongPress()) return; if (window.matchMedia?.(TOUCH_QUERY).matches) { if (selecting) onToggleSelection(entry); else onOpenEntry(entry); } else onEntryClick(event, entry); }}
              onDoubleClick={() => onOpenEntry(entry)}
              onContextMenu={(event) => onEntryContextMenu(event, entry)}
              className={cn(
                "files-tile flex w-full min-w-0 cursor-pointer flex-col items-center gap-2 rounded-xl border p-4 text-center transition-colors handheld:gap-1.5 handheld:border-0 handheld:px-1 handheld:py-2",
                isSelected
                  ? "border-primary/30 bg-primary/15"
                  : "border-transparent hover:bg-background/50 active:bg-foreground/10",
              )}
            >
              <div className="files-tile-icon relative">
                {pendingEntryPath === entry.path ? (
                  <div className="flex size-14 items-center justify-center">
                    <Loader2 className="size-7 animate-spin text-primary" />
                  </div>
                ) : isImage ? (
                  <GridThumbnail entry={entry} />
                ) : (
                  getLargeFileIcon(entry)
                )}
                {entry.starred && pendingEntryPath !== entry.path && (
                  <Star className="absolute -right-1 -top-1 size-3.5 fill-amber-400 text-amber-400" />
                )}
                {selecting && <SelectionMark selected={isSelected} className="absolute -bottom-1 -right-1.5 size-5 rounded-full bg-[var(--mobile-panel)] md:hidden handheld:block" />}
              </div>
              <div className="flex w-full min-w-0 flex-col items-center gap-0.5">
                <span className="line-clamp-2 w-full break-all text-sm font-medium leading-tight text-foreground handheld:break-words handheld:text-[13px] handheld:font-normal">
                  {entry.name}
                </span>
                <span className="hidden w-full truncate text-[11px] leading-tight text-muted-foreground handheld:block">
                  {showLocation ? entryLocation(entry.path) : entry.modified}
                </span>
                {entry.size && <span className="w-full truncate text-2xs text-muted-foreground/60 handheld:text-[11px] handheld:leading-tight handheld:text-muted-foreground">{entry.size}</span>}
              </div>
            </button>
            {/* Long press and right click are invisible to VoiceOver and
                TalkBack: this keeps the item's actions one swipe away, and
                shows up for keyboard focus. */}
            <button
              type="button"
              aria-label={`Actions for ${entry.name}`}
              onClick={(event) => {
                const box = event.currentTarget.getBoundingClientRect();
                const anchored = { clientX: box.left + box.width / 2, clientY: box.bottom, preventDefault: () => event.preventDefault(), stopPropagation: () => event.stopPropagation() } as unknown as MouseEvent;
                onEntryContextMenu(anchored, entry);
              }}
              className="sr-only focus-visible:not-sr-only focus-visible:absolute focus-visible:right-1 focus-visible:top-1 focus-visible:inline-flex focus-visible:size-8 focus-visible:items-center focus-visible:justify-center focus-visible:rounded-full focus-visible:bg-[var(--mobile-panel)] focus-visible:text-foreground"
            >
              <MoreHorizontal24Filled aria-hidden="true" className="size-4" />
            </button>
            </div>
          );
        })}
      </div>
      {limit < entries.length && (
        <div ref={sentinelRef} className="flex items-center justify-center py-4">
          <Loader2 className="size-4 animate-spin text-muted-foreground/40" />
        </div>
      )}
    </>
  );
}

export function FileList({
  entries,
  showLocation,
  isTrashView,
  pendingEntryPath,
  selectedFiles,
  selecting,
  onEntryClick,
  onEntryContextMenu,
  onToggleSelection,
  onOpenEntry,
}: {
  entries: FileEntry[];
  showLocation: boolean;
  isTrashView: boolean;
  pendingEntryPath: string | null;
  selectedFiles: Set<string>;
  selecting: boolean;
  onEntryClick: (event: MouseEvent, entry: FileEntry) => void;
  onEntryContextMenu: (event: MouseEvent, entry: FileEntry) => void;
  onToggleSelection: (entry: FileEntry) => void;
  onOpenEntry: (entry: FileEntry) => void;
}) {
  const [limit, sentinelRef] = useVirtualLimit(entries.length);
  const visible = entries.slice(0, limit);
  const longPress = useLongPress(onEntryContextMenu);

  return (
    <div className="files-list flex flex-col">
      <div className="files-list-header hidden items-center gap-3 border-b md:flex border-glass-border/60 px-3 py-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-muted-foreground/50">
        <span className="min-w-0 flex-1">Name</span>
        {isTrashView && <span className="hidden w-48 text-right lg:block">Original Location</span>}
        {showLocation && <span className="hidden w-48 text-right lg:block">Location</span>}
        <span className="hidden w-20 text-right sm:block">Size</span>
        <span className="hidden w-32 text-right md:block">
          {isTrashView ? "Deleted" : "Modified"}
        </span>
      </div>

      {visible.map((entry) => {
        const { consumeLongPress, ...touch } = longPress(entry);
        return (
        <div key={entry.path} className="files-row flex items-center">
        <button
          {...touch}
          aria-label={showLocation ? `${entry.name}, ${entryLocation(entry.path)}` : entry.name}
          aria-pressed={selecting ? selectedFiles.has(entry.path) : undefined}
          onClick={(event) => { if (consumeLongPress()) return; if (window.matchMedia?.(TOUCH_QUERY).matches) { if (selecting) onToggleSelection(entry); else onOpenEntry(entry); } else onEntryClick(event, entry); }}
          onDoubleClick={() => onOpenEntry(entry)}
          onContextMenu={(event) => onEntryContextMenu(event, entry)}
          className={cn(
            "files-row-button flex min-h-14 min-w-0 flex-1 cursor-pointer items-center gap-3 px-3 py-2.5 text-left transition-colors active:bg-foreground/10 md:min-h-0 handheld:min-h-14",
            selectedFiles.has(entry.path) ? "bg-primary/15" : "hover:bg-background/50",
          )}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <span className="files-row-icon inline-flex shrink-0 items-center justify-center">
              {pendingEntryPath === entry.path ? (
                <Loader2 className="size-4 shrink-0 animate-spin text-primary" />
              ) : (
                getFileIcon(entry)
              )}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium text-foreground">{entry.name}</span>
              <span className="files-meta hidden max-w-full truncate text-xs text-muted-foreground handheld:block">
                {showLocation ? entryLocation(entry.path) : entryMeta(entry)}
              </span>
            </span>
            {entry.starred && pendingEntryPath !== entry.path && (
              <Star className="size-3 shrink-0 fill-amber-400 text-amber-400" />
            )}
          </div>

          {isTrashView && (
            <span
              className="hidden w-48 shrink-0 truncate text-right text-xs text-muted-foreground/60 lg:block"
              title={entry.trashOriginalPath}
            >
              {entry.trashOriginalPath ?? "—"}
            </span>
          )}

          {showLocation && (
            <span
              className="hidden w-48 shrink-0 truncate text-right text-xs text-muted-foreground/60 lg:block"
              title={entry.path}
            >
              {entryLocation(entry.path)}
            </span>
          )}

          <span className="hidden w-20 shrink-0 text-right text-xs text-muted-foreground/60 sm:block">
            {entry.type === "folder" ? "—" : (entry.size ?? "0 B")}
          </span>
          <span className="hidden w-32 shrink-0 text-right text-xs text-muted-foreground/60 md:block">
            {isTrashView
              ? entry.trashDeletedAt
                ? new Date(entry.trashDeletedAt).toLocaleDateString("en-US", {
                    month: "short",
                    day: "numeric",
                    year: "numeric",
                  })
                : "—"
              : entry.modified}
          </span>
        </button>
        {selecting ? <span className="hidden px-3 handheld:flex"><SelectionMark selected={selectedFiles.has(entry.path)} className="size-6" /></span> : <button type="button" onClick={(event) => onEntryContextMenu(event, entry)} aria-label={`Actions for ${entry.name}`} className="hidden min-h-11 min-w-11 rounded-full text-muted-foreground transition-colors active:bg-foreground/10 handheld:inline-flex handheld:items-center handheld:justify-center"><MoreHorizontal24Filled aria-hidden="true" className="size-5" /></button>}
        </div>
        );
      })}

      {limit < entries.length && (
        <div ref={sentinelRef} className="flex items-center justify-center py-4">
          <Loader2 className="size-4 animate-spin text-muted-foreground/40" />
        </div>
      )}
    </div>
  );
}
