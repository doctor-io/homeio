import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/db/drizzle", () => ({ db: {} }));
vi.mock("@/lib/server/modules/files/path-resolver", () => ({}));
vi.mock("@/lib/server/storage/data-root", () => ({ resolveStoreStacksRoot: () => "/tmp" }));
vi.mock("@/lib/server/logging/logger", () => ({ logServerAction: vi.fn() }));

import { gpsToDecimal, iso6709, readMetadata, sortMissing } from "@/lib/server/modules/photos/library";

describe("photo library", () => {
  it("hides photos whose drive is unplugged, brings them back with it, and forgets them after 90 days", () => {
    const now = Date.UTC(2026, 11, 22);
    const daysAgo = (days: number) => new Date(now - days * 86_400_000);
    const row = (id: string, missingSince: Date | null = null) => ({ id, path: `Pictures/${id}.jpg`, missingSince });

    expect(sortMissing([row("a"), row("b")], new Set(), now)).toEqual({ hide: ["a", "b"], show: [], forget: [] });
    expect(sortMissing([row("a", daysAgo(3)), row("b", daysAgo(3)), row("c")], new Set(["Pictures/a.jpg", "Pictures/c.jpg"]), now)).toEqual({ hide: [], show: ["a"], forget: [] });
    // Back after 100 days, but before the scan that would forget it: kept.
    expect(sortMissing([row("a", daysAgo(100)), row("b", daysAgo(100))], new Set(["Pictures/a.jpg"]), now)).toEqual({ hide: [], show: ["a"], forget: ["b"] });
  });

  it("turns EXIF GPS into signed degrees", () => {
    expect(gpsToDecimal([24, 33, 36], "N")).toBeCloseTo(24.56, 2);
    expect(gpsToDecimal([9, 29, 6], "E")).toBeCloseTo(9.485, 3);
    expect(gpsToDecimal([33, 52, 0], "S")).toBeCloseTo(-33.867, 3);
    expect(gpsToDecimal("nope", "N")).toBeNull();
  });

  it("reads a video's ISO 6709 place", () => {
    expect(iso6709("+48.6124+002.2667/")).toEqual({ lat: 48.6124, lon: 2.2667 });
    expect(iso6709("-33.8670+151.2070+012.000/")).toEqual({ lat: -33.867, lon: 151.207 });
    expect(iso6709("+91.0+002.0/")).toBeNull();
    expect(iso6709(undefined)).toBeNull();
  });

  it("reads the date, place, camera and turned size from a real JPEG", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "photos-"));
    const file = path.join(dir, "IMG_1.jpg");
    await sharp({ create: { width: 64, height: 32, channels: 3, background: "#c96" } })
      .jpeg()
      // withExif ignores Orientation; withMetadata is what writes it.
      .withMetadata({ orientation: 6 })
      .withExif({
        IFD0: { Make: "Google", Model: "Pixel 8" },
        IFD2: { DateTimeOriginal: "2026:11:16 18:42:12", FNumber: "17/10", ExposureTime: "1/500", ISOSpeedRatings: "50" },
        IFD3: { GPSLatitudeRef: "N", GPSLatitude: "24/1 33/1 36/1", GPSLongitudeRef: "E", GPSLongitude: "9/1 29/1 6/1" },
      })
      .toFile(file);
    const meta = await readMetadata(file);
    expect(meta.camera).toBe("Pixel 8");
    expect(meta.takenAt?.getFullYear()).toBe(2026);
    expect(meta.lat).toBeCloseTo(24.56, 2);
    expect(meta.lon).toBeCloseTo(9.485, 3);
    expect(meta.exposure).toBe("f/1.7 · 1/500 s · ISO 50");
    // Orientation 6 is a quarter turn: width and height swap.
    expect([meta.width, meta.height]).toEqual([32, 64]);
  });
});
