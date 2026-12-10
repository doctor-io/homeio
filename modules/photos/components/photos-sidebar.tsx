"use client";

import { Film, Heart, Images, MapPin, Users } from "@/components/icons/platform-icons";
import type { PhotoAlbum } from "@/lib/shared/contracts/photos";
import { cn } from "@/lib/utils";
import { sectionBadge, type PhotosStatus, type Section } from "@/modules/photos/components/photos-model";
import type { ComponentType } from "react";

export const PHOTO_SECTIONS: { id: Section; label: string; icon: ComponentType<{ className?: string }>; soon?: boolean }[] = [
  { id: "timeline", label: "Photos", icon: Images },
  { id: "albums", label: "Albums", icon: Images },
  { id: "map", label: "Map", icon: MapPin },
  { id: "people", label: "People", icon: Users },
  { id: "favorites", label: "Favorites", icon: Heart },
  { id: "videos", label: "Videos", icon: Film },
];

type SidebarStatus = PhotosStatus & { scanning?: boolean; done?: number; total?: number };

export function PhotosSidebar({
  section,
  album,
  searching,
  status,
  albums,
  onNavigate,
}: {
  section: Section;
  album: PhotoAlbum | null;
  searching: boolean;
  status: SidebarStatus | undefined;
  albums: PhotoAlbum[] | undefined;
  onNavigate: (section: Section, album: PhotoAlbum | null) => void;
}) {
  return (
    <aside aria-label="Photos sections" className="hidden w-[220px] shrink-0 flex-col gap-1 overflow-y-auto pt-1 @2xl/photos:flex">
      {PHOTO_SECTIONS.map((item) => {
        const Icon = item.icon;
        const current = item.id === section && !(item.id === "albums" && album) && !searching;
        return (
          <button
            key={item.id}
            type="button"
            disabled={item.soon}
            aria-current={current ? "page" : undefined}
            onClick={() => onNavigate(item.id, null)}
            className={cn(
              "flex h-11 shrink-0 items-center gap-3 rounded-full px-3.5 text-left text-[15px] font-semibold transition-colors hover:bg-hover disabled:pointer-events-none disabled:opacity-45",
              current && "bg-accent-soft font-extrabold text-accent-ink",
            )}
          >
            <Icon className="size-5" />
            {item.label}
            <span className="flex-1" />
            <span className="text-[12.5px] font-bold text-fg-2">
              {sectionBadge(item.id, status, albums?.length) || (item.soon ? "Soon" : "")}
            </span>
          </button>
        );
      })}
      {albums?.length ? <span className="px-3.5 pt-3 pb-1 text-[12.5px] font-extrabold tracking-[0.02em] text-fg-2">Albums</span> : null}
      {(albums ?? []).slice(0, 8).map((a) => (
        <button
          key={a.id}
          type="button"
          aria-current={album?.id === a.id ? "page" : undefined}
          onClick={() => onNavigate("albums", a)}
          className={cn("flex h-11 shrink-0 items-center gap-3 rounded-full px-3.5 text-left text-[15px] font-semibold hover:bg-hover", album?.id === a.id && "bg-accent-soft font-extrabold text-accent-ink")}
        >
          {a.coverPhotoId ? (
            // eslint-disable-next-line @next/next/no-img-element -- the cover's thumbnail.
            <img src={`/api/v1/photos/${a.coverPhotoId}/thumb`} alt="" className="size-7 rounded-lg object-cover" />
          ) : (
            <Images className="size-5" />
          )}
          <span className="truncate">{a.name}</span>
        </button>
      ))}
      <span className="flex-1" />
      <div className="flex shrink-0 flex-col gap-1.5 rounded-[18px] bg-surface px-3.5 py-3 shadow-[var(--shadow-hairline)]">
        <span className="flex items-center gap-2 text-[13.5px] font-extrabold">
          <span className={cn("size-2 rounded-full", status?.scanning ? "animate-pulse bg-accent-fill" : "bg-ok")} />
          {status?.scanning ? "Looking for new photos" : "Up to date"}
        </span>
        <span className="text-[12.5px] font-semibold text-fg-2">
          {status?.scanning && status.total ? `${status.done} of ${status.total} read` : "From DATA › Pictures, where the phone sends them"}
        </span>
      </div>
    </aside>
  );
}
