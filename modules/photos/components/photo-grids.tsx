"use client";

import { HomeioIcon } from "@/components/icons/homeio-icon";
import { Heart, Images, Play, Users } from "@/components/icons/platform-icons";
import type { PhotoAlbum, PhotoItem, PhotoPerson } from "@/lib/shared/contracts/photos";
import { cn } from "@/lib/utils";
import { thumbUrl, faceUrl, useAlbums, usePeople, useSetSmart, useSmart } from "@/modules/photos/hooks/usePhotos";
import { useState } from "react";
import { photoCount, timeLabel } from "@/modules/photos/components/photos-model";
import { PILL, ConfirmButton } from "@/modules/photos/components/photos-controls";

export function Tile({ photo, onOpen }: { photo: PhotoItem; onOpen: () => void }) {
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

/** Name an album: a new one, or a new name for one. */
export function PeopleGrid({ onOpen }: { onOpen: (person: PhotoPerson) => void }) {
  const smart = useSmart();
  const setSmart = useSetSmart();
  const [showHidden, setShowHidden] = useState(false);
  const s = smart.data;
  const busy = Boolean(s?.enabled && (s.model !== "ready" || s.working || s.done < s.total));
  const people = usePeople(showHidden, busy);
  if (!s) return <p className="text-[14px] font-semibold text-fg-2">Reading…</p>;
  if (!s.enabled) {
    return (
      <div className="flex flex-col items-center gap-3 py-16 text-center">
        <Users className="size-14 text-fg-2" />
        <span className="text-lg font-extrabold">Faces and search</span>
        <span className="max-w-[460px] text-[14px] leading-relaxed font-semibold text-fg-2">
          Homeio can group photos by the people in them, and find photos by what is in them (“dunes at sunset”). A model runs on this server for that: nothing leaves it. It downloads about 1 GB once, then reads your photos when the server is quiet.
        </span>
        <ConfirmButton
          className={cn(PILL, "bg-accent-fill text-white")}
          disabled={setSmart.isPending}
          title="Turn on faces and search?"
          description="Homeio downloads the photo model (about 1 GB) and reads every photo once."
          action="Turn on"
          onConfirm={() => setSmart.mutate(true)}
        >
          Turn on
        </ConfirmButton>
      </div>
    );
  }
  const percent = s.total ? Math.round((s.done / s.total) * 100) : 100;
  return (
    <div className="flex flex-col gap-4">
      {busy || s.error ? (
        <div className="flex items-center gap-3.5 rounded-[20px] bg-surface px-4 py-3.5 shadow-[var(--shadow-hairline)]">
          <span className="flex min-w-0 flex-1 flex-col gap-1.5">
            <span className="text-[15px] font-extrabold">
              {s.error ? "The photo model stopped" : s.model === "absent" || s.model === "starting" ? "Downloading and starting the photo model" : `Looking for faces · ${s.done.toLocaleString()} of ${s.total.toLocaleString()} photos`}
            </span>
            {s.error ? (
              <span className="text-[13px] font-semibold text-danger-ink">{s.error}</span>
            ) : (
              <span className="block h-2 rounded bg-line">
                <span className={cn("block h-2 rounded bg-accent-fill", s.model !== "ready" && "animate-pulse")} style={{ width: `${s.model === "ready" ? percent : 15}%` }} />
              </span>
            )}
          </span>
          <span className="hidden text-[13px] font-semibold text-fg-2 @3xl/photos:inline">Runs on this server</span>
        </div>
      ) : null}
      {people.data?.length ? (
        <div className="grid grid-cols-3 gap-4 @3xl/photos:grid-cols-5 @5xl/photos:grid-cols-7">
          {people.data.map((person) => (
            <button key={person.id} type="button" onClick={() => onOpen(person)} className={cn("flex flex-col items-center gap-2 text-center", person.hidden && "opacity-50")}>
              {person.coverFaceId ? (
                // eslint-disable-next-line @next/next/no-img-element -- the person's face, cropped by Homeio.
                <img src={faceUrl(person.coverFaceId)} alt="" className="size-[112px] rounded-full object-cover" />
              ) : (
                <span className="flex size-[112px] items-center justify-center rounded-full bg-surface">
                  <Users className="size-8 text-fg-2" />
                </span>
              )}
              <span className={cn("text-[14.5px] font-extrabold", !person.name && "text-link")}>{person.name ?? "Add a name"}</span>
              <span className="-mt-1.5 text-[13px] font-semibold text-fg-2">{photoCount(person.count)}</span>
            </button>
          ))}
        </div>
      ) : !busy ? (
        <p className="text-[14px] font-semibold text-fg-2">No faces found yet. People appear once three photos of the same face are read.</p>
      ) : null}
      <div className="flex gap-2">
        <button type="button" className={cn(PILL, "h-9 bg-surface px-3.5 text-[14px] shadow-[var(--shadow-hairline)]")} aria-pressed={showHidden} onClick={() => setShowHidden(!showHidden)}>
          {showHidden ? "Hide hidden people" : "Show hidden"}
        </button>
        <ConfirmButton
          className={cn(PILL, "h-9 bg-surface px-3.5 text-[14px] text-fg-2 shadow-[var(--shadow-hairline)]")}
          title="Turn off faces and search?"
          description="The photo model stops. Names and people already found are kept."
          action="Turn off"
          onConfirm={() => setSmart.mutate(false)}
        >
          Turn off faces and search
        </ConfirmButton>
      </div>
    </div>
  );
}

export function AlbumGrid({ onOpen }: { onOpen: (album: PhotoAlbum) => void }) {
  const albums = useAlbums();
  if (albums.isLoading) return <p className="text-[14px] font-semibold text-fg-2">Reading albums…</p>;
  if (!albums.data?.length) {
    return (
      <div className="flex flex-col items-center gap-3 py-20 text-center">
        <HomeioIcon name="folder-pictures" size={72} />
        <span className="text-lg font-extrabold">No albums yet</span>
        <span className="max-w-[380px] text-[14px] font-semibold text-fg-2">Make one with New album, or from a photo: “In albums” › New album.</span>
      </div>
    );
  }
  return (
    <div className="grid grid-cols-2 gap-4 @3xl/photos:grid-cols-3 @5xl/photos:grid-cols-4">
      {albums.data.map((album) => (
        <button key={album.id} type="button" onClick={() => onOpen(album)} className="group flex flex-col gap-2 text-left">
          {album.coverPhotoId ? (
            // eslint-disable-next-line @next/next/no-img-element -- the cover's thumbnail.
            <img src={`/api/v1/photos/${album.coverPhotoId}/thumb`} alt="" className="aspect-[4/3] w-full rounded-[20px] object-cover transition-transform duration-200 group-hover:scale-[1.02]" />
          ) : (
            <span className="flex aspect-[4/3] w-full items-center justify-center rounded-[20px] bg-surface text-fg-2">
              <Images className="size-10" />
            </span>
          )}
          <span className="flex flex-col gap-px px-1">
            <span className="text-[15px] font-extrabold">{album.name}</span>
            <span className="text-[13px] font-semibold text-fg-2">{photoCount(album.count)}</span>
          </span>
        </button>
      ))}
    </div>
  );
}
