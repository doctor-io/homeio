"use client";

import { HomeioIcon } from "@/components/icons/homeio-icon";
import { Plus, Search, Upload } from "@/components/icons/platform-icons";
import type { PhotoAlbum, PhotoPerson } from "@/lib/shared/contracts/photos";
import { cn } from "@/lib/utils";
import { useAlbums, useCreateAlbum, useEditAlbum, useEditPerson, usePeople, usePersonPhotos, usePhotoSearch, usePhotoList, usePhotoStatus, useUploadPhotos, type PhotoFilter } from "@/modules/photos/hooks/usePhotos";
import { useEffect, useMemo, useRef, useState } from "react";
import { PhotoMap } from "@/modules/photos/components/photo-map";
import { PHOTO_SECTIONS, PhotosSidebar } from "@/modules/photos/components/photos-sidebar";
import { emptyState, groupByDay, headerCount, type Section } from "@/modules/photos/components/photos-model";
import { PILL, AlbumNameDialog, ConfirmButton } from "@/modules/photos/components/photos-controls";
import { Viewer } from "@/modules/photos/components/photo-viewer";
import { Tile, PeopleGrid, AlbumGrid } from "@/modules/photos/components/photo-grids";

// Board CPho_*: the Photos app. A sidebar of sections, a timeline grouped by
// day, albums, and a viewer with the photo's details. Map, People and Search
// come in the next slices.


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
  const days = useMemo(() => groupByDay(photos, searching), [photos, searching]);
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
  // Going to a section starts it fresh: no album, place, person, search or open photo.
  function navigate(next: Section, nextAlbum: PhotoAlbum | null) {
    setSection(next);
    setAlbum(nextAlbum);
    setMapPick(null);
    setPerson(null);
    setQuery("");
    setSearchInput("");
    setOpen(null);
  }
  const counts = headerCount({
    section,
    searching,
    searchCount: search.data?.length,
    personCount: livePerson?.count,
    mapPickCount: mapPick?.ids.length,
    albumCount: liveAlbum?.count,
    albumsTotal: albums.data?.length ?? 0,
    status: s,
  });
  const empty = emptyState({ searching, inAlbum: albumId !== null, section, scanning: s?.scanning });
  const title = searching ? `“${query}”` : livePerson ? (livePerson.name ?? "Add a name") : (liveAlbum?.name ?? mapPick?.label ?? PHOTO_SECTIONS.find((x) => x.id === section)!.label);

  return (
    <div className="@container/photos relative flex h-full gap-3.5 px-3.5 pb-3.5 font-sans text-fg">
      <PhotosSidebar section={section} album={album} searching={searching} status={s} albums={albums.data} onNavigate={navigate} />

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
                  <span className="text-lg font-extrabold">{empty.title}</span>
                  <span className="max-w-[380px] text-[14px] font-semibold text-fg-2">{empty.hint}</span>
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
