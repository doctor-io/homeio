"use client";

import { ChevronLeft, ChevronRight, Download, Star, Trash2 } from "@/components/icons/platform-icons";
import { IMAGE_EXTS } from "@/lib/shared/media-types";
import { cn } from "@/lib/utils";
import { formatFileSize, formatShortDate } from "@/modules/files/components/file-manager-presenters";
import {
  siblingsOfKind,
  ViewerButton,
  type FileViewerProps,
} from "@/modules/files/components/viewers/file-viewer";
import { useEffect, useRef } from "react";

// "Photo viewer" from the canvas: the photo on a dark stage, the folder's other
// photos underneath, and what there is to know about it on the side.

const STRIP_RADIUS = 2;

export function PhotoViewer({
  entry,
  assetUrl,
  siblings,
  folderLabel,
  onOpen,
  onDownload,
  onTrash,
  onToggleStar,
}: FileViewerProps) {
  const photos = siblingsOfKind(siblings, IMAGE_EXTS);
  const index = photos.findIndex((photo) => photo.path === entry.path);
  // The folder's version carries the live star; the opened copy may be stale.
  const current = index >= 0 ? photos[index]! : entry;
  const previous = index > 0 ? photos[index - 1] : undefined;
  const next = index >= 0 && index < photos.length - 1 ? photos[index + 1] : undefined;
  const strip = index >= 0 ? photos.slice(Math.max(0, index - STRIP_RADIUS), index + STRIP_RADIUS + 1) : [];
  const stageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    stageRef.current?.focus({ preventScroll: true });
  }, []);

  return (
    <div className="flex min-h-0 flex-1 gap-3.5">
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <div
          ref={stageRef}
          tabIndex={-1}
          aria-label={`${entry.name}, photo ${index + 1} of ${photos.length}`}
          onKeyDown={(event) => {
            if (event.key === "ArrowLeft" && previous) onOpen(previous);
            if (event.key === "ArrowRight" && next) onOpen(next);
          }}
          className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-[22px] bg-[#111318] outline-none"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            key={entry.path}
            src={assetUrl(entry.path)}
            alt={entry.name}
            draggable={false}
            className="animate-homeio-in max-h-full max-w-full object-contain"
          />
          {previous ? (
            <button
              type="button"
              aria-label="Previous photo"
              onClick={() => onOpen(previous)}
              className="absolute top-1/2 left-4 flex size-11 -translate-y-1/2 items-center justify-center rounded-full bg-white/85 text-[#111318] transition-colors hover:bg-white"
            >
              <ChevronLeft className="size-[18px]" strokeWidth={2.6} />
            </button>
          ) : null}
          {next ? (
            <button
              type="button"
              aria-label="Next photo"
              onClick={() => onOpen(next)}
              className="absolute top-1/2 right-4 flex size-11 -translate-y-1/2 items-center justify-center rounded-full bg-white/85 text-[#111318] transition-colors hover:bg-white"
            >
              <ChevronRight className="size-[18px]" strokeWidth={2.6} />
            </button>
          ) : null}
        </div>
        {strip.length > 1 ? (
          <div className="flex shrink-0 justify-center gap-2">
            {strip.map((photo) => {
              const active = photo.path === entry.path;
              return (
                <button
                  key={photo.path}
                  type="button"
                  aria-label={photo.name}
                  aria-current={active ? "true" : undefined}
                  onClick={() => onOpen(photo)}
                  className={cn(
                    "h-14 w-[84px] overflow-hidden rounded-xl transition-opacity",
                    active ? "outline-[3px] outline-offset-2 outline-accent-fill outline-solid" : "opacity-70 hover:opacity-100",
                  )}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={assetUrl(photo.path)} alt="" loading="lazy" className="size-full object-cover" />
                </button>
              );
            })}
          </div>
        ) : null}
      </div>

      <aside className="hidden w-[300px] shrink-0 flex-col gap-3.5 overflow-y-auto rounded-[22px] bg-bg p-5 @3xl/files:flex">
        <h1 className="text-[22px] leading-tight font-extrabold break-words">{entry.name}</h1>
        <div className="flex gap-2">
          <ViewerButton
            label={current.starred ? "Remove star" : "Add star"}
            pressed={Boolean(current.starred)}
            onClick={() => onToggleStar(current)}
          >
            <Star className={cn(current.starred && "fill-amber-400 text-amber-400")} />
          </ViewerButton>
          <ViewerButton label="Download" onClick={() => onDownload(entry)}>
            <Download />
          </ViewerButton>
          <ViewerButton
            label="Move to Trash"
            onClick={() => {
              const after = next ?? previous;
              onTrash(entry);
              if (after) onOpen(after);
            }}
          >
            <Trash2 />
          </ViewerButton>
        </div>
        <dl className="flex flex-col gap-3 rounded-[18px] bg-surface p-4 shadow-[var(--shadow-hairline)]">
          {[
            { label: "Modified", value: entry.modifiedAt ? formatShortDate(new Date(entry.modifiedAt)) : "—" },
            { label: "Size", value: typeof entry.sizeBytes === "number" ? formatFileSize(entry.sizeBytes) : "—" },
            { label: "Folder", value: folderLabel },
            { label: "In this folder", value: photos.length === 1 ? "1 photo" : `Photo ${index + 1} of ${photos.length}` },
          ].map((row) => (
            <div key={row.label} className="flex flex-col gap-px">
              <dt className="text-xs font-bold text-fg-2">{row.label}</dt>
              <dd className="text-[15px] font-bold break-words">{row.value}</dd>
            </div>
          ))}
        </dl>
      </aside>
    </div>
  );
}
