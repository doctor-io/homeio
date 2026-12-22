"use client";

import { ChevronLeft, ChevronRight, Download, Heart, Images, Trash2 } from "@/components/icons/platform-icons";
import type { PhotoItem } from "@/lib/shared/contracts/photos";
import { cn } from "@/lib/utils";
import { lightVideoUrl, originalUrl, previewUrl, faceUrl, useAlbums, useCreateAlbum, useEditAlbum, usePeopleIn, usePhotoAlbums, useToggleFavorite, useTrashPhoto } from "@/modules/photos/hooks/usePhotos";
import { useEffect, useState } from "react";
import { bytes, dayLabel, timeLabel } from "@/modules/photos/components/photos-model";
import { AlbumNameDialog, ConfirmButton } from "@/modules/photos/components/photos-controls";

function InAlbums({ photo, albumId }: { photo: PhotoItem; albumId: string | null }) {
  const of = usePhotoAlbums(photo.id);
  const albums = useAlbums();
  const edit = useEditAlbum();
  const create = useCreateAlbum();
  const [naming, setNaming] = useState(false);
  const missing = (albums.data ?? []).filter((a) => !(of.data ?? []).some((x) => x.id === a.id));
  return (
    <>
      <span className="text-sm font-extrabold">In albums</span>
      <span className="flex flex-wrap gap-1.5">
        {(of.data ?? []).map((album) => (
          <span key={album.id} className="flex h-[34px] items-center gap-1 rounded-full bg-bg pr-1.5 pl-3.5 text-sm font-bold">
            {album.name}
            {album.id === albumId ? null : (
              <button type="button" aria-label={`Take out of ${album.name}`} className="flex size-6 items-center justify-center rounded-full hover:bg-hover" onClick={() => edit.mutate({ id: album.id, remove: [photo.id] })}>
                ×
              </button>
            )}
          </span>
        ))}
        <select
          aria-label="Add to an album"
          value=""
          onChange={(event) => {
            const value = event.target.value;
            if (value === "__new") setNaming(true);
            else if (value) edit.mutate({ id: value, add: [photo.id] });
          }}
          className="h-[34px] rounded-full bg-bg px-3 text-sm font-bold"
        >
          <option value="">+ Add</option>
          {missing.map((album) => (
            <option key={album.id} value={album.id}>
              {album.name}
            </option>
          ))}
          <option value="__new">New album…</option>
        </select>
      </span>
      {naming ? <AlbumNameDialog title="New album" initial="" action="Create" onSave={(name) => create.mutateAsync({ name, photoIds: [photo.id] })} onOpenChange={setNaming} /> : null}
    </>
  );
}

function PeopleIn({ photo, onPerson }: { photo: PhotoItem; onPerson: (personId: string) => void }) {
  const people = usePeopleIn(photo.id);
  if (!people.data?.length) return null;
  return (
    <>
      <span className="text-sm font-extrabold">People</span>
      <span className="flex flex-wrap gap-2">
        {people.data.map((face) =>
          face.personId ? (
            <button key={face.faceId} type="button" onClick={() => onPerson(face.personId!)} title={face.name ?? "Add a name"} className="flex items-center gap-2 rounded-full bg-bg py-1 pr-3 pl-1 text-[13px] font-bold">
              {/* eslint-disable-next-line @next/next/no-img-element -- the face, cropped by Homeio. */}
              <img src={faceUrl(face.faceId)} alt="" className="size-8 rounded-full object-cover" />
              {face.name ?? "Add a name"}
            </button>
          ) : (
            // eslint-disable-next-line @next/next/no-img-element -- a face not grouped with anyone yet.
            <img key={face.faceId} src={faceUrl(face.faceId)} alt="Someone not recognised yet" title="Not recognised yet" className="size-10 rounded-full object-cover opacity-70" />
          ),
        )}
      </span>
    </>
  );
}

/** The 720p copy when there is one. Chosen once: a copy ready meanwhile must not cut the video being watched. */
function Video({ photo }: { photo: PhotoItem }) {
  const [light, setLight] = useState(photo.hasLightVideo);
  return (
    <video
      src={light ? lightVideoUrl(photo) : originalUrl(photo)}
      controls
      autoPlay
      // A dropped connection is no reason to ask for the heavier original.
      onError={(event) => event.currentTarget.error?.code !== MediaError.MEDIA_ERR_NETWORK && setLight(false)}
      className="size-full object-contain"
    />
  );
}

export function Viewer({ photos, index, albumId, onIndex, onClose, onPerson }: { photos: PhotoItem[]; index: number; albumId: string | null; onIndex: (i: number) => void; onClose: () => void; onPerson: (personId: string) => void }) {
  const photo = photos[index]!;
  const favorite = useToggleFavorite();
  const trash = useTrashPhoto();
  const edit = useEditAlbum();
  const go = (step: number) => onIndex(Math.min(Math.max(index + step, 0), photos.length - 1));

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Typing, or answering a dialog over the viewer: Escape closes that, not the photo.
      if ((event.target as HTMLElement | null)?.closest("input, select, textarea, [role=alertdialog]")) return;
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
          <Video key={photo.id} photo={photo} />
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
          {albumId ? (
            <button type="button" aria-label="Take out of this album" title="Take out of this album" className={roundButton} onClick={() => edit.mutate({ id: albumId, remove: [photo.id] }, { onSuccess: () => (photos.length > 1 ? go(index === photos.length - 1 ? -1 : 0) : onClose()) })}>
              <Images className="size-5" />
            </button>
          ) : null}
          <ConfirmButton
            aria-label="Move to Trash"
            className={roundButton}
            disabled={trash.isPending}
            title={`Move ${photo.name} to the Trash?`}
            description="You can put it back from the Trash in Files."
            action="Move to Trash"
            danger
            onConfirm={() => trash.mutate(photo, { onSuccess: () => (photos.length > 1 ? go(index === photos.length - 1 ? -1 : 0) : onClose()) })}
          >
            <Trash2 className="size-5" />
          </ConfirmButton>
        </div>
        <button type="button" aria-label="Previous" disabled={index === 0} className={cn(roundButton, "absolute top-1/2 left-3.5 -translate-y-1/2")} onClick={() => go(-1)}>
          <ChevronLeft className="size-5" />
        </button>
        <button type="button" aria-label="Next" disabled={index === photos.length - 1} className={cn(roundButton, "absolute top-1/2 right-3.5 -translate-y-1/2")} onClick={() => go(1)}>
          <ChevronRight className="size-5" />
        </button>
      </div>
      <aside aria-label="About this photo" className="hidden w-[300px] shrink-0 flex-col gap-3.5 overflow-y-auto rounded-[20px] bg-surface p-[18px] shadow-[var(--shadow-hairline)] @3xl/photos:flex">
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
        <PeopleIn photo={photo} onPerson={onPerson} />
        <InAlbums photo={photo} albumId={albumId} />
        <span className="flex-1" />
        <span className="text-[13px] font-semibold break-all text-fg-2">Original in DATA › {photo.path.split("/").slice(0, -1).join(" › ")}</span>
      </aside>
    </div>
  );
}

/** A button that asks first, in Homeio's own dialog rather than the browser's confirm(). */
