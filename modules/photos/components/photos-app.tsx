"use client";

import { HomeioIcon } from "@/components/icons/homeio-icon";
import { ChevronLeft, ChevronRight, Download, Film, Heart, Images, MapPin, Play, Search, Trash2, Upload, Users, X } from "@/components/icons/platform-icons";
import type { PhotoItem } from "@/lib/shared/contracts/photos";
import { cn } from "@/lib/utils";
import {
  originalUrl,
  previewUrl,
  thumbUrl,
  usePhotoList,
  usePhotoStatus,
  useToggleFavorite,
  useTrashPhoto,
  useUploadPhotos,
  type PhotoFilter,
} from "@/modules/photos/hooks/usePhotos";
import { useEffect, useMemo, useRef, useState, type ComponentType } from "react";

// Board CPho_*: the Photos app. A sidebar of sections, a timeline grouped by
// day, and a viewer with the photo's details. Albums, Map, People and Search
// come in the next slices.

type Section = "timeline" | "favorites" | "videos" | "albums" | "map" | "people";

const SECTIONS: { id: Section; label: string; icon: ComponentType<{ className?: string }>; soon?: boolean }[] = [
  { id: "timeline", label: "Photos", icon: Images },
  { id: "albums", label: "Albums", icon: Images, soon: true },
  { id: "map", label: "Map", icon: MapPin, soon: true },
  { id: "people", label: "People", icon: Users, soon: true },
  { id: "favorites", label: "Favorites", icon: Heart },
  { id: "videos", label: "Videos", icon: Film },
];

// EXIF dates carry no time zone: they are stored as the camera's wall clock in
// UTC, so they are shown in UTC to read what the camera read.
const dayLabel = (iso: string) => {
  const date = new Date(iso);
  const today = new Date();
  const sameDay = (a: Date, b: Date) => a.getUTCFullYear() === b.getUTCFullYear() && a.getUTCMonth() === b.getUTCMonth() && a.getUTCDate() === b.getUTCDate();
  if (sameDay(date, today)) return "Today";
  if (sameDay(date, new Date(today.getTime() - 86_400_000))) return "Yesterday";
  return date.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: date.getUTCFullYear() === today.getUTCFullYear() ? undefined : "numeric", timeZone: "UTC" });
};
const timeLabel = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" });
const dayKey = (iso: string) => iso.slice(0, 10);
const bytes = (n: number) => (n > 1_000_000 ? `${(n / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1000))} KB`);

function Tile({ photo, onOpen }: { photo: PhotoItem; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} aria-label={`${photo.name}, ${timeLabel(photo.takenAt)}`} className="group relative aspect-square overflow-hidden rounded-xl bg-line focus-visible:outline-2 focus-visible:outline-accent-fill">
      {photo.hasThumb ? (
        // eslint-disable-next-line @next/next/no-img-element -- served by Homeio, already sized.
        <img src={thumbUrl(photo)} alt="" loading="lazy" className="size-full object-cover transition-transform duration-200 group-hover:scale-[1.03]" />
      ) : (
        <span className="flex size-full items-center justify-center bg-surface text-fg-2">{photo.isVideo ? <Play className="size-8" /> : <Images className="size-8" />}</span>
      )}
      {photo.isVideo && photo.hasThumb ? <Play className="absolute right-2 bottom-2 size-5 text-white drop-shadow" /> : null}
      {photo.favorite ? <Heart className="absolute top-2 right-2 size-4 fill-white text-white drop-shadow" /> : null}
    </button>
  );
}

function Viewer({ photos, index, onIndex, onClose }: { photos: PhotoItem[]; index: number; onIndex: (i: number) => void; onClose: () => void }) {
  const photo = photos[index]!;
  const favorite = useToggleFavorite();
  const trash = useTrashPhoto();
  const go = (step: number) => onIndex(Math.min(Math.max(index + step, 0), photos.length - 1));

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "ArrowLeft") go(-1);
      else if (event.key === "ArrowRight") go(1);
      else if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const roundButton = "flex size-11 items-center justify-center rounded-full bg-black/50 text-white transition-colors hover:bg-black/70 disabled:opacity-40";
  return (
    <div role="dialog" aria-label={photo.name} className="absolute inset-0 z-20 flex gap-3.5 bg-bg p-3.5">
      <div className="relative min-w-0 flex-1 overflow-hidden rounded-[20px] bg-[#0B0B0E]">
        {photo.isVideo ? (
          <video key={photo.id} src={originalUrl(photo)} controls autoPlay className="size-full object-contain" />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element -- the server's preview, sized for the screen.
          <img key={photo.id} src={previewUrl(photo)} alt={photo.name} className="size-full object-contain" />
        )}
        <div className="absolute top-3.5 left-3.5 flex gap-1.5">
          <button type="button" aria-label="Back to Photos" className={roundButton} onClick={onClose}>
            <ChevronLeft className="size-5" />
          </button>
        </div>
        <div className="absolute top-3.5 right-3.5 flex gap-1.5">
          <button type="button" aria-label={photo.favorite ? "Remove from favorites" : "Favorite"} aria-pressed={photo.favorite} className={roundButton} onClick={() => favorite.mutate(photo)}>
            <Heart className={cn("size-5", photo.favorite && "fill-white")} />
          </button>
          <a aria-label="Download" className={roundButton} href={originalUrl(photo)} download={photo.name}>
            <Download className="size-5" />
          </a>
          <button
            type="button"
            aria-label="Move to Trash"
            className={roundButton}
            disabled={trash.isPending}
            onClick={() => {
              if (!window.confirm(`Move ${photo.name} to the Trash?`)) return;
              trash.mutate(photo, { onSuccess: () => (photos.length > 1 ? go(index === photos.length - 1 ? -1 : 0) : onClose()) });
            }}
          >
            <Trash2 className="size-5" />
          </button>
        </div>
        <button type="button" aria-label="Previous" disabled={index === 0} className={cn(roundButton, "absolute top-1/2 left-3.5 -translate-y-1/2")} onClick={() => go(-1)}>
          <ChevronLeft className="size-5" />
        </button>
        <button type="button" aria-label="Next" disabled={index === photos.length - 1} className={cn(roundButton, "absolute top-1/2 right-3.5 -translate-y-1/2")} onClick={() => go(1)}>
          <ChevronRight className="size-5" />
        </button>
      </div>
      <aside aria-label="About this photo" className="hidden w-[300px] shrink-0 flex-col gap-3.5 rounded-[20px] bg-surface p-[18px] shadow-[var(--shadow-hairline)] @3xl/photos:flex">
        <span className="flex flex-col gap-0.5">
          <span className="text-lg font-extrabold">
            {dayLabel(photo.takenAt)}, {timeLabel(photo.takenAt)}
          </span>
          <span className="text-[13px] font-semibold break-all text-fg-2">
            {photo.name} · {bytes(photo.sizeBytes)}
          </span>
        </span>
        {photo.lat !== null && photo.lon !== null ? (
          <span className="flex flex-col gap-0.5">
            <span className="text-sm font-extrabold">{photo.place ?? "Where it was taken"}</span>
            <span className="text-[13px] font-semibold text-fg-2">
              {photo.lat.toFixed(4)}, {photo.lon.toFixed(4)}
            </span>
          </span>
        ) : null}
        {photo.camera || photo.exposure ? (
          <span className="flex flex-col gap-0.5">
            <span className="text-sm font-extrabold">{[photo.camera, photo.exposure].filter(Boolean).join(" · ")}</span>
            {photo.width && photo.height ? (
              <span className="text-[13px] font-semibold text-fg-2">
                {photo.width} × {photo.height}
              </span>
            ) : null}
          </span>
        ) : null}
        <span className="flex-1" />
        <span className="text-[13px] font-semibold break-all text-fg-2">Original in DATA › {photo.path.split("/").slice(0, -1).join(" › ")}</span>
      </aside>
    </div>
  );
}

export function PhotosApp() {
  const [section, setSection] = useState<Section>("timeline");
  const filter: PhotoFilter = section === "favorites" ? "favorites" : section === "videos" ? "videos" : "all";
  const list = usePhotoList(filter);
  const status = usePhotoStatus();
  const upload = useUploadPhotos();
  const [open, setOpen] = useState<number | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const photos = useMemo(() => list.data?.pages.flat() ?? [], [list.data]);
  const days = useMemo(() => {
    const groups: { key: string; label: string; items: { photo: PhotoItem; index: number }[] }[] = [];
    photos.forEach((photo, index) => {
      const key = dayKey(photo.takenAt);
      if (groups.at(-1)?.key !== key) groups.push({ key, label: dayLabel(photo.takenAt), items: [] });
      groups.at(-1)!.items.push({ photo, index });
    });
    return groups;
  }, [photos]);

  // Load the next page when the bottom of the grid comes into view.
  useEffect(() => {
    const node = sentinel.current;
    if (!node) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting && list.hasNextPage && !list.isFetchingNextPage) void list.fetchNextPage();
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [list]);

  const s = status.data;
  const counts = s ? `${s.photos.toLocaleString()} photos${s.videos ? ` · ${s.videos.toLocaleString()} videos` : ""}` : " ";
  const title = SECTIONS.find((x) => x.id === section)!.label;

  return (
    <div className="@container/photos relative flex h-full gap-3.5 px-3.5 pb-3.5 font-sans text-fg">
      <aside aria-label="Photos sections" className="hidden w-[220px] shrink-0 flex-col gap-1 pt-1 @2xl/photos:flex">
        {SECTIONS.map((item) => {
          const Icon = item.icon;
          const current = item.id === section;
          return (
            <button
              key={item.id}
              type="button"
              disabled={item.soon}
              aria-current={current ? "page" : undefined}
              onClick={() => (setSection(item.id), setOpen(null))}
              className={cn(
                "flex h-11 items-center gap-3 rounded-full px-3.5 text-left text-[15px] font-semibold transition-colors hover:bg-hover disabled:pointer-events-none disabled:opacity-45",
                current && "bg-accent-soft font-extrabold text-accent-ink",
              )}
            >
              <Icon className="size-5" />
              {item.label}
              <span className="flex-1" />
              <span className="text-[12.5px] font-bold text-fg-2">
                {item.id === "timeline" && s ? (s.photos + s.videos).toLocaleString() : item.id === "favorites" && s?.favorites ? s.favorites : item.id === "videos" && s?.videos ? s.videos : item.soon ? "Soon" : ""}
              </span>
            </button>
          );
        })}
        <span className="flex-1" />
        <div className="flex flex-col gap-1.5 rounded-[18px] bg-surface px-3.5 py-3 shadow-[var(--shadow-hairline)]">
          <span className="flex items-center gap-2 text-[13.5px] font-extrabold">
            <span className={cn("size-2 rounded-full", s?.scanning ? "animate-pulse bg-accent-fill" : "bg-ok")} />
            {s?.scanning ? "Looking for new photos" : "Up to date"}
          </span>
          <span className="text-[12.5px] font-semibold text-fg-2">
            {s?.scanning && s.total ? `${s.done} of ${s.total} read` : "From DATA › Pictures, where the phone sends them"}
          </span>
        </div>
      </aside>

      <div className="relative flex min-w-0 flex-1 flex-col gap-4 overflow-hidden rounded-[24px] bg-bg px-[22px] pt-5">
        <div className="flex flex-wrap items-end gap-2.5">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-[13px] font-semibold text-fg-2">{counts}</span>
            <h1 className="m-0 text-[32px] font-extrabold tracking-[-0.02em]">{title}</h1>
          </div>
          <label className="hidden h-11 w-[300px] items-center gap-2.5 rounded-full bg-surface px-4 text-[15px] font-semibold text-fg-2 opacity-60 shadow-[var(--shadow-hairline)] @3xl/photos:flex" title="Search by people, places and things comes with the next update">
            <Search className="size-[18px]" />
            Search people, places, things
          </label>
          <input ref={fileInput} type="file" accept="image/*,video/*" multiple hidden onChange={(event) => (event.target.files?.length ? upload.mutate([...event.target.files]) : undefined, (event.target.value = ""))} />
          <button type="button" disabled={upload.isPending} onClick={() => fileInput.current?.click()} className="flex h-11 items-center gap-2 rounded-full bg-accent-fill px-5 text-[15px] font-bold text-white disabled:opacity-60">
            <Upload className="size-4" />
            {upload.isPending ? "Uploading…" : "Upload"}
          </button>
        </div>
        {upload.error ? <p role="alert" className="m-0 text-[13px] font-semibold text-danger-ink">{(upload.error as Error).message}</p> : null}

        <div className="-mx-[22px] min-h-0 flex-1 overflow-y-auto px-[22px] pb-5">
          {list.isLoading ? <p className="text-[14px] font-semibold text-fg-2">Reading the library…</p> : null}
          {list.error ? <p role="alert" className="text-[14px] font-semibold text-danger-ink">{(list.error as Error).message}</p> : null}
          {list.data && photos.length === 0 ? (
            <div className="flex flex-col items-center gap-3 py-20 text-center">
              <HomeioIcon name="folder-pictures" size={72} />
              <span className="text-lg font-extrabold">{section === "timeline" ? "No photos yet" : section === "favorites" ? "No favorites yet" : "No videos yet"}</span>
              <span className="max-w-[380px] text-[14px] font-semibold text-fg-2">
                {section === "timeline" ? "Turn on Camera backup in the Homeio app, import them from a USB drive, or upload them here." : section === "favorites" ? "Tap the heart on a photo to find it here." : "Videos from the phone and uploads show here."}
              </span>
            </div>
          ) : null}
          <div className="flex flex-col gap-3.5">
            {days.map((day) => (
              <section key={day.key} aria-label={day.label} className="flex flex-col gap-2">
                <h2 className="m-0 flex items-baseline gap-2.5 text-[17px] font-extrabold">
                  {day.label}
                  <span className="text-[13px] font-semibold text-fg-2">{day.items.length}</span>
                </h2>
                <div className="grid grid-cols-3 gap-1.5 @2xl/photos:grid-cols-5 @4xl/photos:grid-cols-6 @6xl/photos:grid-cols-8">
                  {day.items.map(({ photo, index }) => (
                    <Tile key={photo.id} photo={photo} onOpen={() => setOpen(index)} />
                  ))}
                </div>
              </section>
            ))}
          </div>
          <div ref={sentinel} className="h-8" />
        </div>
        {open !== null && photos[open] ? <Viewer photos={photos} index={open} onIndex={setOpen} onClose={() => setOpen(null)} /> : null}
      </div>
      {open !== null ? (
        <button type="button" aria-label="Close the photo" className="sr-only" onClick={() => setOpen(null)}>
          <X />
        </button>
      ) : null}
    </div>
  );
}
