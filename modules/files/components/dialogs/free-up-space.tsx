"use client";

import { HomeioIcon } from "@/components/icons/homeio-icon";
import type { HomeioIconName } from "@/components/icons/icon-assets";
import { Check } from "@/components/icons/platform-icons";
import type { CleanupRequest, CleanupSummary } from "@/lib/shared/contracts/files";
import { cn } from "@/lib/utils";
import { formatFileSize, normalizePathForDisplay } from "@/modules/files/components/file-manager-presenters";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

// "Data disk almost full" and "Free up space" from the hard-states boards.

/** At or past this much used, Files says so and offers to clean up. */
export const ALMOST_FULL_PERCENT = 95;

export type DiskSpace = { percent: number; freeBytes: number | null; totalBytes: number | null };

const CLEANUP_KEY = ["files", "cleanup"] as const;

async function readJson<T>(response: Response, fallback: string): Promise<T> {
  const json = (await response.json().catch(() => ({}))) as { data?: T; error?: string };
  if (!response.ok) throw new Error(json.error ?? fallback);
  return json.data as T;
}

export function useCleanupSummary(enabled: boolean) {
  return useQuery({
    queryKey: CLEANUP_KEY,
    queryFn: async () => readJson<CleanupSummary>(await fetch("/api/v1/files/cleanup", { cache: "no-store" }), "Couldn’t measure what can be freed."),
    enabled,
    staleTime: 60_000,
  });
}

function useRunCleanup() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (ticked: CleanupRequest) =>
      readJson(
        await fetch("/api/v1/files/cleanup", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(ticked),
        }),
        "Couldn’t free up space.",
      ),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: CLEANUP_KEY });
      void queryClient.invalidateQueries({ queryKey: ["files"] });
      void queryClient.invalidateQueries({ queryKey: ["system"] });
    },
  });
}

type Item = { id: keyof CleanupRequest; icon: HomeioIconName; title: string; detail: string; bytes: number };

function itemsFor(summary: CleanupSummary | undefined): Item[] {
  if (!summary) return [];
  const items: Item[] = [];
  if (summary.trash.count > 0)
    items.push({
      id: "trash",
      icon: "trash",
      title: "Empty the Trash",
      detail: `${summary.trash.count} ${summary.trash.count === 1 ? "item" : "items"} in the Trash`,
      bytes: summary.trash.bytes ?? 0,
    });
  if (summary.oldDownloads.count > 0)
    items.push({
      id: "oldDownloads",
      icon: "folder-downloads",
      title: "Old downloads",
      detail: `Not changed for 30 days · ${summary.oldDownloads.count} ${summary.oldDownloads.count === 1 ? "file" : "files"}`,
      bytes: summary.oldDownloads.bytes,
    });
  if (summary.unusedImages && summary.unusedImages.bytes > 0)
    items.push({ id: "unusedImages", icon: "apps", title: "Unused app images", detail: "Left behind by updates", bytes: summary.unusedImages.bytes });
  return items;
}

/** Trash and unused images are safe; old downloads are someone's files, so they wait for a tick. */
const TICKED_BY_DEFAULT = new Set<keyof CleanupRequest>(["trash", "unusedImages"]);

function freeText(space: DiskSpace) {
  return space.freeBytes !== null && space.totalBytes
    ? `${formatFileSize(space.freeBytes)} free of ${formatFileSize(space.totalBytes)}`
    : null;
}

export function DiskFullBanner({ space, onFreeUp }: { space: DiskSpace; onFreeUp: () => void }) {
  return (
    <div role="alert" className="mx-[22px] mt-3 flex shrink-0 items-center gap-3 rounded-[18px] bg-danger-soft px-3.5 py-3 text-danger-ink">
      <HomeioIcon name="data-disk" size={30} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-[15px] font-extrabold">The data disk is almost full</span>
        <span className="text-[13px] font-semibold">
          {space.freeBytes !== null && space.totalBytes
            ? `${formatFileSize(space.freeBytes)} left of ${formatFileSize(space.totalBytes)}. `
            : ""}
          New uploads and app updates may fail.
        </span>
      </span>
      <button type="button" onClick={onFreeUp} className="h-9 shrink-0 rounded-full bg-[#D92D20] px-3.5 text-[13px] font-extrabold text-white hover:brightness-110">
        Free up space
      </button>
    </div>
  );
}

function UsedBar({ space, afterBytes }: { space: DiskSpace; afterBytes?: number }) {
  const freeing = afterBytes && space.totalBytes ? Math.min(space.percent, (afterBytes / space.totalBytes) * 100) : 0;
  return (
    <div role="img" aria-label={`${Math.round(space.percent)}% used`} className="flex h-2.5 gap-0.5 overflow-hidden rounded-[5px] bg-surface-3">
      <span className="bg-accent-fill" style={{ width: `${space.percent - freeing}%` }} />
      {freeing > 0 ? <span className="bg-ok" style={{ width: `${freeing}%` }} /> : null}
    </div>
  );
}

/** The side panel next to the files while the disk is almost full. */
export function FreeUpAside({
  space,
  onFreeUp,
  onReviewDownloads,
}: {
  space: DiskSpace;
  onFreeUp: () => void;
  onReviewDownloads: () => void;
}) {
  const summary = useCleanupSummary(true);
  const run = useRunCleanup();
  const items = itemsFor(summary.data);
  const safeBytes = items.filter((item) => item.id !== "oldDownloads").reduce((sum, item) => sum + item.bytes, 0);
  const verb = { trash: "Empty", oldDownloads: "Review", unusedImages: "Clean" } as const;

  return (
    <aside aria-label="Free up space" className="flex w-[340px] shrink-0 flex-col gap-1.5 rounded-[22px] bg-surface p-[18px] shadow-[var(--shadow-hairline)]">
      <h2 className="text-base font-extrabold">Free up space</h2>
      <div className="mt-1.5 mb-0.5">
        <UsedBar space={space} />
      </div>
      <span className="text-xs font-bold text-fg-2">{freeText(space)}</span>
      {summary.isLoading ? <span className="py-3 text-[13px] font-semibold text-fg-2">Looking for space…</span> : null}
      {items.map((item) => (
        <div key={item.id} className="flex items-center gap-3 border-b border-hairline py-2.5">
          <HomeioIcon name={item.icon} size={34} />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="text-sm font-extrabold">{item.id === "trash" ? "Trash" : item.title}</span>
            <span className="truncate text-xs font-semibold text-fg-2">{item.detail}</span>
          </span>
          <span className="mr-1 text-sm font-extrabold whitespace-nowrap">{formatFileSize(item.bytes)}</span>
          <button
            type="button"
            disabled={run.isPending}
            onClick={() => (item.id === "oldDownloads" ? onReviewDownloads() : run.mutate({ [item.id]: true }))}
            className="h-8 shrink-0 rounded-full bg-surface-2 px-3.5 text-[13px] font-bold hover:bg-surface-3 disabled:opacity-60"
          >
            {verb[item.id]}
          </button>
        </div>
      ))}
      {safeBytes > 0 ? (
        <span className="mt-2 text-sm font-extrabold text-ok-ink">
          You can free {formatFileSize(safeBytes)} without touching your files.
        </span>
      ) : summary.data && items.length === 0 ? (
        <span className="mt-2 text-[13px] font-semibold text-fg-2">Nothing safe to remove. The biggest files are yours to judge.</span>
      ) : null}
      <button type="button" onClick={onFreeUp} className="mt-2 self-start text-sm font-bold text-link hover:underline">
        See the biggest files
      </button>
    </aside>
  );
}

export function FreeUpDialog({
  space,
  onClose,
  onShowPath,
}: {
  space: DiskSpace;
  onClose: () => void;
  /** Opens the folder holding a file, in Files. */
  onShowPath: (segments: string[]) => void;
}) {
  const summary = useCleanupSummary(true);
  const run = useRunCleanup();
  const items = itemsFor(summary.data);
  const [ticked, setTicked] = useState<Set<keyof CleanupRequest>>(new Set(TICKED_BY_DEFAULT));
  const chosen = items.filter((item) => ticked.has(item.id));
  const freeing = chosen.reduce((sum, item) => sum + item.bytes, 0);
  const after = space.freeBytes !== null ? space.freeBytes + freeing : null;

  function toggle(id: keyof CleanupRequest) {
    setTicked((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function free() {
    await run.mutateAsync(Object.fromEntries(chosen.map((item) => [item.id, true])));
    onClose();
  }

  return (
    <div
      className="homeio-anim-overlay absolute inset-0 z-[205] flex items-center justify-center bg-scrim px-4 backdrop-blur-[4px]"
      data-state="open"
      onPointerDown={(event) => event.target === event.currentTarget && onClose()}
      onKeyDown={(event) => event.key === "Escape" && onClose()}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label="Free up space"
        data-state="open"
        className="homeio-anim-dialog flex max-h-full w-full max-w-[620px] flex-col gap-[18px] overflow-y-auto rounded-[28px] bg-surface p-6 font-sans text-fg shadow-[var(--shadow-panel)]"
      >
        <div className="flex items-center gap-3.5">
          <HomeioIcon name="data-disk" size={56} />
          <div className="flex min-w-0 flex-col gap-0.5">
            <h1 className="text-[28px] leading-tight font-extrabold tracking-[-0.02em]">Free up space</h1>
            <span className="text-sm font-semibold text-fg-2">Data disk{freeText(space) ? ` · ${freeText(space)}` : ""}</span>
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <UsedBar space={space} afterBytes={freeing} />
          <span className="flex flex-wrap gap-x-4 text-[13px] font-bold text-fg-2">
            <span className="flex items-center gap-1.5"><span className="size-2 rounded-full bg-accent-fill" />Used</span>
            {freeing > 0 ? <span className="flex items-center gap-1.5"><span className="size-2 rounded-full bg-ok" />Freed</span> : null}
            <span className="flex-1" />
            {after !== null ? <span className="text-ok-ink">After cleaning: {formatFileSize(after)} free</span> : null}
          </span>
        </div>

        <div className="flex flex-col gap-1">
          <span className="text-sm font-extrabold">Safe to remove</span>
          {summary.isLoading ? <span className="py-2 text-sm font-semibold text-fg-2">Looking for space…</span> : null}
          {summary.data && items.length === 0 ? (
            <span className="py-2 text-sm font-semibold text-fg-2">The Trash is empty and no app image is left over.</span>
          ) : null}
          {items.map((item) => (
            <label key={item.id} className="flex cursor-pointer items-center gap-3 rounded-[16px] px-2 py-2 hover:bg-hover">
              <input type="checkbox" className="peer sr-only" checked={ticked.has(item.id)} onChange={() => toggle(item.id)} />
              <span
                aria-hidden
                className={cn(
                  "flex size-[22px] shrink-0 items-center justify-center rounded-full peer-focus-visible:ring-[3px] peer-focus-visible:ring-ring/40",
                  ticked.has(item.id) ? "bg-accent-fill text-white" : "border-2 border-line-strong",
                )}
              >
                {ticked.has(item.id) ? <Check className="size-3" strokeWidth={3.6} /> : null}
              </span>
              <HomeioIcon name={item.icon} size={34} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-[15px] font-extrabold">{item.title}</span>
                <span className="truncate text-[13px] font-semibold text-fg-2">{item.detail}</span>
              </span>
              {item.id === "oldDownloads" ? (
                <button
                  type="button"
                  onClick={(event) => {
                    event.preventDefault();
                    onShowPath(["Download"]);
                  }}
                  className="text-sm font-bold text-link hover:underline"
                >
                  Review
                </button>
              ) : null}
              <span className="text-sm font-extrabold whitespace-nowrap">{formatFileSize(item.bytes)}</span>
            </label>
          ))}
        </div>

        {summary.data && summary.data.biggest.length > 0 ? (
          <div className="flex flex-col gap-1">
            <span className="text-sm font-extrabold">Biggest files, for you to decide</span>
            {summary.data.biggest.map((file) => {
              const segments = file.path.split("/");
              const name = segments.pop()!;
              return (
                <div key={file.path} className="flex items-center gap-3 px-2 py-1.5">
                  <HomeioIcon name="files" size={28} />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-sm font-extrabold">{name}</span>
                    <span className="truncate text-xs font-semibold text-fg-2">
                      {segments.length > 0 ? normalizePathForDisplay(segments).join(" › ") : "Data"}
                    </span>
                  </span>
                  <span className="text-sm font-extrabold whitespace-nowrap">{formatFileSize(file.bytes)}</span>
                  <button
                    type="button"
                    onClick={() => onShowPath(segments)}
                    className="h-8 rounded-full bg-surface-2 px-3.5 text-[13px] font-bold hover:bg-surface-3"
                  >
                    Show
                  </button>
                </div>
              );
            })}
          </div>
        ) : null}

        {run.error ? (
          <p role="alert" className="rounded-2xl bg-danger-soft px-4 py-3 text-sm font-semibold text-danger-ink">
            {run.error.message}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-2.5">
          <span className="min-w-0 flex-1 text-[13px] font-semibold text-fg-2">
            {ticked.has("oldDownloads") && chosen.some((item) => item.id === "oldDownloads")
              ? "Old downloads are deleted for good, not moved to the Trash."
              : "Only what you tick is removed. Your own files stay."}
          </span>
          <button type="button" onClick={onClose} className="h-11 rounded-full bg-surface-2 px-5 text-[15px] font-bold hover:bg-surface-3">
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void free()}
            disabled={chosen.length === 0 || run.isPending}
            className="h-11 rounded-full bg-accent-fill px-5 text-[15px] font-extrabold text-white hover:brightness-110 disabled:opacity-50"
          >
            {run.isPending ? "Freeing…" : freeing > 0 ? `Free ${formatFileSize(freeing)}` : "Free up"}
          </button>
        </div>
      </section>
    </div>
  );
}

/** "Upload stopped": a file bigger than the room left, caught before it starts. */
export function UploadStopped({
  name,
  needsBytes,
  freeBytes,
  onFreeUp,
  onDismiss,
}: {
  name: string;
  needsBytes: number;
  freeBytes: number;
  /** Left out on another drive: cleaning the data disk makes no room there. */
  onFreeUp?: () => void;
  onDismiss: () => void;
}) {
  return (
    <div role="alert" className="animate-homeio-in absolute right-4 bottom-4 z-30 flex w-[min(380px,calc(100%-2rem))] gap-3 rounded-[22px] bg-surface px-4 py-3.5 shadow-[0_16px_40px_rgba(0,0,0,0.22)]">
      <span className="flex size-[34px] shrink-0 items-center justify-center rounded-full bg-danger-soft text-base font-black text-danger-ink">!</span>
      <span className="flex min-w-0 flex-1 flex-col gap-[3px]">
        <span className="text-[15px] font-extrabold">Upload stopped</span>
        <span className="text-[13px] font-semibold break-words text-fg-2">
          {name} needs {formatFileSize(needsBytes)}; {formatFileSize(freeBytes)} is free.
        </span>
        <span className="mt-2 flex gap-2">
          {onFreeUp ? (
            <button type="button" onClick={onFreeUp} className="h-[34px] rounded-full bg-accent-fill px-3.5 text-[13px] font-extrabold text-white hover:brightness-110">
              Free up space
            </button>
          ) : null}
          <button type="button" onClick={onDismiss} className="h-[34px] rounded-full px-3.5 text-[13px] font-bold hover:bg-hover">
            Dismiss
          </button>
        </span>
      </span>
    </div>
  );
}

/** The file (or files) that won't fit, or null when the upload can go ahead. */
export function uploadThatWontFit(files: File[], freeBytes: number | null) {
  if (freeBytes === null || files.length === 0) return null;
  const needs = files.reduce((sum, file) => sum + file.size, 0);
  if (needs <= freeBytes) return null;
  return { name: files.length === 1 ? files[0]!.name : `${files.length} files`, needsBytes: needs };
}
