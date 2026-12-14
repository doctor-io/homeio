import { describe, expect, it } from "vitest";
import type { PhotoItem } from "@/lib/shared/contracts/photos";
import {
  bytes,
  dayLabel,
  emptyState,
  groupByDay,
  headerCount,
  photoCount,
  sectionBadge,
} from "@/modules/photos/components/photos-model";

const NOW = new Date("2026-12-08T15:00:00Z");
const photo = (id: string, takenAt: string) => ({ id, takenAt }) as PhotoItem;

describe("photos model", () => {
  it("names today and yesterday in UTC, the camera's wall clock", () => {
    expect(dayLabel("2026-12-08T23:30:00Z", NOW)).toBe("Today");
    expect(dayLabel("2026-12-07T00:10:00Z", NOW)).toBe("Yesterday");
    expect(dayLabel("2025-06-01T12:00:00Z", NOW)).toContain("2025");
    expect(dayLabel("2026-06-01T12:00:00Z", NOW)).not.toContain("2026");
  });

  it("formats sizes and counts", () => {
    expect(bytes(2_500_000)).toBe("2.5 MB");
    expect(bytes(200)).toBe("1 KB");
    expect(photoCount(1)).toBe("1 photo");
    expect(photoCount(3)).toBe("3 photos");
  });

  it("groups the timeline by day and keeps each photo's index", () => {
    const days = groupByDay(
      [photo("a", "2026-12-08T10:00:00Z"), photo("b", "2026-12-08T09:00:00Z"), photo("c", "2026-12-01T09:00:00Z")],
      false,
      NOW,
    );
    expect(days.map((day) => [day.key, day.items.map((item) => item.index)])).toEqual([
      ["2026-12-08", [0, 1]],
      ["2026-12-01", [2]],
    ]);
    expect(days[0].label).toBe("Today");
  });

  it("keeps search results in one group, in their order, and none when empty", () => {
    const days = groupByDay([photo("b", "2026-01-01T00:00:00Z"), photo("a", "2026-12-08T00:00:00Z")], true, NOW);
    expect(days).toHaveLength(1);
    expect(days[0].items.map((item) => item.photo.id)).toEqual(["b", "a"]);
    expect(groupByDay([], true, NOW)).toEqual([]);
  });

  it("shows a sidebar badge only when there is something to count", () => {
    const status = { photos: 1200, videos: 3, favorites: 0 };
    expect(sectionBadge("timeline", status, 0)).toBe((1203).toLocaleString());
    expect(sectionBadge("favorites", status, 0)).toBe("");
    expect(sectionBadge("videos", status, 0)).toBe(3);
    expect(sectionBadge("albums", status, 2)).toBe(2);
    expect(sectionBadge("map", status, 2)).toBe("");
  });

  it("says what is in view above the title", () => {
    const base = {
      section: "timeline" as const,
      searching: false,
      searchCount: undefined,
      personCount: undefined,
      mapPickCount: undefined,
      albumCount: undefined,
      albumsTotal: 0,
      status: undefined,
    };
    expect(headerCount({ ...base, searching: true })).toBe("Searching…");
    expect(headerCount({ ...base, searching: true, searchCount: 2 })).toBe("2 photos");
    expect(headerCount({ ...base, section: "people" })).toBe("Found on this server · nothing leaves it");
    expect(headerCount({ ...base, section: "people", personCount: 1 })).toBe("1 photo");
    expect(headerCount({ ...base, section: "map" })).toBe("Where your photos were taken");
    expect(headerCount({ ...base, section: "albums", albumsTotal: 1 })).toBe("1 album");
    expect(headerCount({ ...base, section: "albums", albumCount: 4 })).toBe("4 photos");
    expect(headerCount({ ...base, status: { photos: 5, videos: 0 } })).toBe("5 photos");
    expect(headerCount({ ...base, status: { photos: 5, videos: 2 } })).toBe("5 photos · 2 videos");
  });

  it("explains an empty grid by where you are", () => {
    expect(emptyState({ searching: true, inAlbum: true, section: "albums" }).title).toBe("Nothing found");
    expect(emptyState({ searching: false, inAlbum: true, section: "albums" }).title).toBe("This album is empty");
    expect(emptyState({ searching: false, inAlbum: false, section: "timeline" }).title).toBe("No photos yet");
    expect(emptyState({ searching: false, inAlbum: false, section: "favorites" }).title).toBe("No favorites yet");
    expect(emptyState({ searching: false, inAlbum: false, section: "videos" }).title).toBe("No videos yet");
    expect(emptyState({ searching: false, inAlbum: false, section: "timeline", scanning: true }).title).toBe("Looking for your photos");
    expect(emptyState({ searching: true, inAlbum: false, section: "timeline", scanning: true }).title).toBe("Nothing found");
  });
});
