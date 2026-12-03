"use client";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { HomeioIcon } from "@/components/icons/homeio-icon";
import { ChevronLeft, ChevronRight, Download, Film, Heart, Images, MapPin, Play, Plus, Search, Trash2, Upload, Users } from "@/components/icons/platform-icons";
import type { PhotoAlbum, PhotoItem, PhotoPerson } from "@/lib/shared/contracts/photos";
import { cn } from "@/lib/utils";
import {
  originalUrl,
  previewUrl,
  thumbUrl,
  faceUrl,
  useAlbums,
  useCreateAlbum,
  useEditAlbum,
  useEditPerson,
  usePeople,
  usePeopleIn,
  usePersonPhotos,
  usePhotoSearch,
  useSetSmart,
  useSmart,
  usePhotoAlbums,
  usePhotoList,
  usePhotoStatus,
  useToggleFavorite,
  useTrashPhoto,
  useUploadPhotos,
  type PhotoFilter,
} from "@/modules/photos/hooks/usePhotos";
import { useEffect, useMemo, useRef, useState, type ComponentProps, type ComponentType, type ReactNode } from "react";
import { PhotoMap } from "@/modules/photos/components/photo-map";

// Board CPho_*: the Photos app. A sidebar of sections, a timeline grouped by
// day, albums, and a viewer with the photo's details. Map, People and Search
// come in the next slices.

type Section = "timeline" | "favorites" | "videos" | "albums" | "map" | "people";

const SECTIONS: { id: Section; label: string; icon: ComponentType<{ className?: string }>; soon?: boolean }[] = [
  { id: "timeline", label: "Photos", icon: Images },
  { id: "albums", label: "Albums", icon: Images },
  { id: "map", label: "Map", icon: MapPin },
  { id: "people", label: "People", icon: Users },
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
const photoCount = (n: number) => `${n.toLocaleString()} ${n === 1 ? "photo" : "photos"}`;

const PILL = "flex h-11 items-center gap-2 rounded-full px-5 text-[15px] font-bold disabled:opacity-60";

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

/** Name an album: a new one, or a new name for one. */
function AlbumNameDialog({ title, initial, action, onSave, onOpenChange, description = "Photos stay where they are: an album only gathers them.", placeholder = "Iceland 2026" }: { title: string; initial: string; action: string; onSave: (name: string) => Promise<unknown>; onOpenChange: (open: boolean) => void; description?: string; placeholder?: string }) {
  const [name, setName] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    setError(null);
    try {
      await onSave(name.trim());
      onOpenChange(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <input autoFocus aria-label="Name" value={name} onChange={(event) => setName(event.target.value)} onKeyDown={(event) => event.key === "Enter" && name.trim() && void save()} placeholder={placeholder} className="h-12 rounded-[14px] border border-line bg-surface px-4 text-[15px] font-semibold outline-none focus:border-accent-fill" />
        {error ? <p role="alert" className="m-0 text-[13px] font-semibold text-danger-ink">{error}</p> : null}
        <DialogFooter>
          <button type="button" className={cn(PILL, "bg-bg")} onClick={() => onOpenChange(false)}>
            Cancel
          </button>
          <button type="button" className={cn(PILL, "bg-accent-fill text-white")} disabled={busy || !name.trim()} onClick={() => void save()}>
            {action}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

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

function Viewer({ photos, index, albumId, onIndex, onClose, onPerson }: { photos: PhotoItem[]; index: number; albumId: string | null; onIndex: (i: number) => void; onClose: () => void; onPerson: (personId: string) => void }) {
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
function ConfirmButton({
  title,
  description,
  action,
  danger,
  onConfirm,
  children,
  ...button
}: {
  title: string;
  description: string;
  action: string;
  danger?: boolean;
  onConfirm: () => void;
  children: ReactNode;
} & Omit<ComponentProps<"button">, "onClick" | "title">) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <button type="button" {...button}>
          {children}
        </button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction className={danger ? "bg-danger-fill text-white hover:brightness-110" : undefined} onClick={onConfirm}>
            {action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Board CPho_people: who is in the photos, found on this server. Off until turned on: it runs a model. */
function PeopleGrid({ onOpen }: { onOpen: (person: PhotoPerson) => void }) {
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

function AlbumGrid({ onOpen }: { onOpen: (album: PhotoAlbum) => void }) {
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

export function PhotosApp() {
  const [section, setSection] = useState<Section>("timeline");
  const [album, setAlbum] = useState<PhotoAlbum | null>(null);
  const [dialog, setDialog] = useState<"new" | "rename" | null>(null);
  const [mapPick, setMapPick] = useState<{ ids: string[]; label: string } | null>(null);
  const [person, setPerson] = useState<PhotoPerson | null>(null);
  const [searchInput, setSearchInput] = useState("");
  const [query, setQuery] = useState("");
  const [naming, setNaming] = useState(false);
  const filter: PhotoFilter = section === "favorites" ? "favorites" : section === "videos" ? "videos" : "all";
  const albumId = section === "albums" ? (album?.id ?? null) : null;
  const searching = query.trim().length > 0;
  const showMap = section === "map" && mapPick === null && !searching;
  const showPeople = section === "people" && person === null && !searching;
  const showGrid = (section !== "albums" || album !== null) && !showMap && !showPeople;
  const list = usePhotoList(filter, albumId, section === "map" ? (mapPick?.ids ?? null) : null);
  const status = usePhotoStatus();
  const upload = useUploadPhotos();
  const createAlbum = useCreateAlbum();
  const editAlbum = useEditAlbum();
  const albums = useAlbums();
  const personPhotos = usePersonPhotos(section === "people" ? (person?.id ?? null) : null);
  const search = usePhotoSearch(query);
  const peopleList = usePeople(true, false);
  const editPerson = useEditPerson();
  const livePerson = person ? (peopleList.data?.find((x) => x.id === person.id) ?? person) : null;
  const [open, setOpen] = useState<number | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const listPhotos = useMemo(() => list.data?.pages.flat() ?? [], [list.data]);
  const showingPerson = section === "people" && person !== null;
  const photos = useMemo(
    () => (searching ? (search.data ?? []) : showingPerson ? (personPhotos.data ?? []) : listPhotos),
    [searching, search.data, showingPerson, personPhotos.data, listPhotos],
  );
  const loading = searching ? search.isLoading : section === "people" && person ? personPhotos.isLoading : list.isLoading;
  const days = useMemo(() => {
    const groups: { key: string; label: string; items: { photo: PhotoItem; index: number }[] }[] = [];
    // Search results keep their order (best first): one group, no days.
    if (searching) return photos.length ? [{ key: "results", label: "Best matches first", items: photos.map((photo, index) => ({ photo, index })) }] : [];
    photos.forEach((photo, index) => {
      const key = dayKey(photo.takenAt);
      if (groups.at(-1)?.key !== key) groups.push({ key, label: dayLabel(photo.takenAt), items: [] });
      groups.at(-1)!.items.push({ photo, index });
    });
    return groups;
  }, [photos, searching]);
  // The album as the server has it now (renamed, count changed).
  const liveAlbum = album ? (albums.data?.find((a) => a.id === album.id) ?? album) : null;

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
  const counts = searching
    ? search.data
      ? photoCount(search.data.length)
      : "Searching…"
    : section === "people"
      ? livePerson
        ? photoCount(livePerson.count)
        : "Found on this server · nothing leaves it"
      : section === "map"
      ? mapPick
        ? photoCount(mapPick.ids.length)
        : "Where your photos were taken"
      : section === "albums"
      ? liveAlbum
        ? photoCount(liveAlbum.count)
        : `${albums.data?.length ?? 0} ${albums.data?.length === 1 ? "album" : "albums"}`
      : s
        ? `${s.photos.toLocaleString()} photos${s.videos ? ` · ${s.videos.toLocaleString()} videos` : ""}`
        : " ";
  const title = searching ? `“${query}”` : livePerson ? (livePerson.name ?? "Add a name") : (liveAlbum?.name ?? mapPick?.label ?? SECTIONS.find((x) => x.id === section)!.label);

  return (
    <div className="@container/photos relative flex h-full gap-3.5 px-3.5 pb-3.5 font-sans text-fg">
      <aside aria-label="Photos sections" className="hidden w-[220px] shrink-0 flex-col gap-1 overflow-y-auto pt-1 @2xl/photos:flex">
        {SECTIONS.map((item) => {
          const Icon = item.icon;
          const current = item.id === section && !(item.id === "albums" && album) && !searching;
          return (
            <button
              key={item.id}
              type="button"
              disabled={item.soon}
              aria-current={current ? "page" : undefined}
              onClick={() => (setSection(item.id), setAlbum(null), setMapPick(null), setPerson(null), setQuery(""), setSearchInput(""), setOpen(null))}
              className={cn(
                "flex h-11 shrink-0 items-center gap-3 rounded-full px-3.5 text-left text-[15px] font-semibold transition-colors hover:bg-hover disabled:pointer-events-none disabled:opacity-45",
                current && "bg-accent-soft font-extrabold text-accent-ink",
              )}
            >
              <Icon className="size-5" />
              {item.label}
              <span className="flex-1" />
              <span className="text-[12.5px] font-bold text-fg-2">
                {item.id === "timeline" && s
                  ? (s.photos + s.videos).toLocaleString()
                  : item.id === "favorites" && s?.favorites
                    ? s.favorites
                    : item.id === "videos" && s?.videos
                      ? s.videos
                      : item.id === "albums" && albums.data?.length
                        ? albums.data.length
                        : item.soon
                          ? "Soon"
                          : ""}
              </span>
            </button>
          );
        })}
        {albums.data?.length ? <span className="px-3.5 pt-3 pb-1 text-[12.5px] font-extrabold tracking-[0.02em] text-fg-2">Albums</span> : null}
        {(albums.data ?? []).slice(0, 8).map((a) => (
          <button
            key={a.id}
            type="button"
            aria-current={album?.id === a.id ? "page" : undefined}
            onClick={() => (setSection("albums"), setAlbum(a), setMapPick(null), setPerson(null), setQuery(""), setSearchInput(""), setOpen(null))}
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
            <span className="text-[13px] font-semibold text-fg-2">
              {searching || liveAlbum || mapPick || livePerson ? (
                <button
                  type="button"
                  className="font-bold text-link hover:underline"
                  onClick={() => (searching ? (setQuery(""), setSearchInput("")) : liveAlbum ? setAlbum(null) : livePerson ? setPerson(null) : setMapPick(null))}
                >
                  {searching ? "Clear search" : liveAlbum ? "Albums" : livePerson ? "People" : "Map"}
                </button>
              ) : null}
              {searching || liveAlbum || mapPick || livePerson ? " · " : null}
              {counts}
            </span>
            <h1 className="m-0 truncate text-[32px] font-extrabold tracking-[-0.02em]">{title}</h1>
          </div>
          {livePerson && !searching ? (
            <>
              <button type="button" className={cn(PILL, "bg-surface shadow-[var(--shadow-hairline)]")} onClick={() => setNaming(true)}>
                {livePerson.name ? "Rename" : "Add a name"}
              </button>
              <button type="button" className={cn(PILL, "bg-surface shadow-[var(--shadow-hairline)]")} onClick={() => editPerson.mutate({ id: livePerson.id, hidden: !livePerson.hidden }, { onSuccess: () => !livePerson.hidden && setPerson(null) })}>
                {livePerson.hidden ? "Show in People" : "Hide"}
              </button>
            </>
          ) : liveAlbum ? (
            <>
              <button type="button" className={cn(PILL, "bg-surface shadow-[var(--shadow-hairline)]")} onClick={() => setDialog("rename")}>
                Rename
              </button>
              <ConfirmButton
                className={cn(PILL, "bg-surface text-danger-ink shadow-[var(--shadow-hairline)]")}
                title={`Delete the album “${liveAlbum.name}”?`}
                description="Its photos stay in Photos."
                action="Delete album"
                danger
                onConfirm={() => editAlbum.mutate({ id: liveAlbum.id, delete: true }, { onSuccess: () => setAlbum(null) })}
              >
                Delete album
              </ConfirmButton>
            </>
          ) : section === "map" ? null : section === "albums" ? (
            <button type="button" className={cn(PILL, "bg-accent-fill text-white")} onClick={() => setDialog("new")}>
              <Plus className="size-4" />
              New album
            </button>
          ) : (
            <>
              <form role="search" className="hidden h-11 w-[300px] items-center gap-2.5 rounded-full bg-surface px-4 shadow-[var(--shadow-hairline)] focus-within:shadow-[0_0_0_2px_var(--color-accent-fill)] @3xl/photos:flex" onSubmit={(event) => (event.preventDefault(), setQuery(searchInput.trim()), setOpen(null))}>
                <Search className="size-[18px] text-fg-2" />
                <input
                  type="search"
                  aria-label="Search photos"
                  value={searchInput}
                  onChange={(event) => (setSearchInput(event.target.value), event.target.value === "" && setQuery(""))}
                  placeholder="Search people, places, things"
                  className="min-w-0 flex-1 bg-transparent text-[15px] font-semibold outline-none placeholder:text-fg-2"
                />
              </form>
              <input ref={fileInput} type="file" accept="image/*,video/*" multiple hidden onChange={(event) => (event.target.files?.length ? upload.mutate([...event.target.files]) : undefined, (event.target.value = ""))} />
              <button type="button" disabled={upload.isPending} onClick={() => fileInput.current?.click()} className={cn(PILL, "bg-accent-fill text-white")}>
                <Upload className="size-4" />
                {upload.isPending ? "Uploading…" : "Upload"}
              </button>
            </>
          )}
        </div>
        {upload.error ? <p role="alert" className="m-0 text-[13px] font-semibold text-danger-ink">{(upload.error as Error).message}</p> : null}

        <div className={cn("-mx-[22px] min-h-0 flex-1", showMap ? "" : "overflow-y-auto px-[22px] pb-5")}>
          {showMap ? (
            <PhotoMap onPick={(ids, label) => setMapPick({ ids, label })} />
          ) : showPeople ? (
            <PeopleGrid onOpen={setPerson} />
          ) : !showGrid ? (
            <AlbumGrid onOpen={setAlbum} />
          ) : (
            <>
              {loading ? <p className="text-[14px] font-semibold text-fg-2">{searching ? "Searching…" : "Reading the library…"}</p> : null}
              {searching && search.error ? <p role="alert" className="text-[14px] font-semibold text-danger-ink">{(search.error as Error).message}</p> : null}
              {list.error ? <p role="alert" className="text-[14px] font-semibold text-danger-ink">{(list.error as Error).message}</p> : null}
              {!loading && photos.length === 0 && (searching ? search.data : section === "people" && person ? personPhotos.data : list.data) ? (
                <div className="flex flex-col items-center gap-3 py-20 text-center">
                  <HomeioIcon name="folder-pictures" size={72} />
                  <span className="text-lg font-extrabold">{searching ? "Nothing found" : albumId ? "This album is empty" : section === "timeline" ? "No photos yet" : section === "favorites" ? "No favorites yet" : "No videos yet"}</span>
                  <span className="max-w-[380px] text-[14px] font-semibold text-fg-2">
                    {searching
                      ? "Try other words, a place or a person’s name. Searching by what is in a photo needs Faces and search, in People."
                      : albumId
                      ? "Open a photo and add it here from “In albums”."
                      : section === "timeline"
                        ? "Turn on Camera backup in the Homeio app, import them from a USB drive, or upload them here."
                        : section === "favorites"
                          ? "Tap the heart on a photo to find it here."
                          : "Videos from the phone and uploads show here."}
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
            </>
          )}
        </div>
        {open !== null && photos[open] ? (
          <Viewer
            photos={photos}
            index={open}
            albumId={albumId}
            onIndex={setOpen}
            onClose={() => setOpen(null)}
            onPerson={(personId) => {
              setOpen(null);
              setQuery("");
              setSearchInput("");
              setSection("people");
              setPerson(peopleList.data?.find((x) => x.id === personId) ?? { id: personId, name: null, hidden: false, coverFaceId: null, count: 0 });
            }}
          />
        ) : null}
      </div>
      {dialog === "new" ? <AlbumNameDialog title="New album" initial="" action="Create" onSave={(name) => createAlbum.mutateAsync({ name }).then((created) => setAlbum(created))} onOpenChange={(o) => !o && setDialog(null)} /> : null}
      {naming && livePerson ? (
        <AlbumNameDialog title={livePerson.name ? "Rename" : "Who is this?"} initial={livePerson.name ?? ""} action="Save" description="The name stays on this server. Search finds their photos by it." placeholder="Name" onSave={(name) => editPerson.mutateAsync({ id: livePerson.id, name })} onOpenChange={(o) => !o && setNaming(false)} />
      ) : null}
      {dialog === "rename" && liveAlbum ? <AlbumNameDialog title="Rename the album" initial={liveAlbum.name} action="Rename" onSave={(name) => editAlbum.mutateAsync({ id: liveAlbum.id, name })} onOpenChange={(o) => !o && setDialog(null)} /> : null}
    </div>
  );
}
