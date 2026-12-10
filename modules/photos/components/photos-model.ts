import type { PhotoItem } from "@/lib/shared/contracts/photos";

export type Section = "timeline" | "favorites" | "videos" | "albums" | "map" | "people";

export type PhotosStatus = {
  photos: number;
  videos: number;
  favorites?: number;
};

// EXIF dates carry no time zone: they are stored as the camera's wall clock in
// UTC, so they are shown in UTC to read what the camera read.
export const dayLabel = (iso: string, now = new Date()) => {
  const date = new Date(iso);
  const sameDay = (a: Date, b: Date) => a.getUTCFullYear() === b.getUTCFullYear() && a.getUTCMonth() === b.getUTCMonth() && a.getUTCDate() === b.getUTCDate();
  if (sameDay(date, now)) return "Today";
  if (sameDay(date, new Date(now.getTime() - 86_400_000))) return "Yesterday";
  return date.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: date.getUTCFullYear() === now.getUTCFullYear() ? undefined : "numeric", timeZone: "UTC" });
};
export const timeLabel = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" });
export const bytes = (n: number) => (n > 1_000_000 ? `${(n / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1000))} KB`);
export const photoCount = (n: number) => `${n.toLocaleString()} ${n === 1 ? "photo" : "photos"}`;

export type DayGroup = { key: string; label: string; items: { photo: PhotoItem; index: number }[] };

/** The timeline's days, newest first as the list comes. Search results keep their order (best first): one group, no days. */
export function groupByDay(photos: PhotoItem[], searching: boolean, now = new Date()): DayGroup[] {
  if (searching) return photos.length ? [{ key: "results", label: "Best matches first", items: photos.map((photo, index) => ({ photo, index })) }] : [];
  const groups: DayGroup[] = [];
  photos.forEach((photo, index) => {
    const key = photo.takenAt.slice(0, 10);
    if (groups.at(-1)?.key !== key) groups.push({ key, label: dayLabel(photo.takenAt, now), items: [] });
    groups.at(-1)!.items.push({ photo, index });
  });
  return groups;
}

/** The small count beside a section in the sidebar; empty when there is nothing to say. */
export function sectionBadge(section: Section, status: PhotosStatus | undefined, albumCount: number | undefined): string | number {
  if (section === "timeline" && status) return (status.photos + status.videos).toLocaleString();
  if (section === "favorites" && status?.favorites) return status.favorites;
  if (section === "videos" && status?.videos) return status.videos;
  if (section === "albums" && albumCount) return albumCount;
  return "";
}

/** The line above the title: how many photos are in view, or what the section is for. */
export function headerCount(view: {
  section: Section;
  searchCount: number | undefined;
  searching: boolean;
  personCount: number | undefined;
  mapPickCount: number | undefined;
  albumCount: number | undefined;
  albumsTotal: number;
  status: PhotosStatus | undefined;
}): string {
  if (view.searching) return view.searchCount === undefined ? "Searching…" : photoCount(view.searchCount);
  if (view.section === "people") return view.personCount === undefined ? "Found on this server · nothing leaves it" : photoCount(view.personCount);
  if (view.section === "map") return view.mapPickCount === undefined ? "Where your photos were taken" : photoCount(view.mapPickCount);
  if (view.section === "albums") {
    if (view.albumCount !== undefined) return photoCount(view.albumCount);
    return `${view.albumsTotal} ${view.albumsTotal === 1 ? "album" : "albums"}`;
  }
  const s = view.status;
  return s ? `${s.photos.toLocaleString()} photos${s.videos ? ` · ${s.videos.toLocaleString()} videos` : ""}` : " ";
}

/** What an empty grid says, and how to fill it. */
export function emptyState(view: { searching: boolean; inAlbum: boolean; section: Section; scanning?: boolean }): { title: string; hint: string } {
  if (view.scanning && !view.searching && !view.inAlbum) return { title: "Looking for your photos", hint: "They show here as they are read." };
  if (view.searching) return { title: "Nothing found", hint: "Try other words, a place or a person’s name. Searching by what is in a photo needs Faces and search, in People." };
  if (view.inAlbum) return { title: "This album is empty", hint: "Open a photo and add it here from “In albums”." };
  if (view.section === "timeline") return { title: "No photos yet", hint: "Turn on Camera backup in the Homeio app, import them from a USB drive, or upload them here." };
  if (view.section === "favorites") return { title: "No favorites yet", hint: "Tap the heart on a photo to find it here." };
  return { title: "No videos yet", hint: "Videos from the phone and uploads show here." };
}
