import { describe, expect, it } from "vitest";
import {
  APPEARANCE_RADIUS_MAX,
  APPEARANCE_RADIUS_MIN,
  DEFAULT_APPEARANCE_SETTINGS,
  HOMEIO_WALLPAPER,
  moveOver,
  orderBy,
  resolveTheme,
  resolveWallpaperSrc,
  sanitizeAppearanceSettings,
} from "@/lib/desktop/appearance";

describe("sanitizeAppearanceSettings", () => {
  it("keeps the system theme so it can follow the browser", () => {
    expect(sanitizeAppearanceSettings({ theme: "system" }).theme).toBe("system");
  });

  it("defaults new installs to the system theme and the blue accent", () => {
    expect(sanitizeAppearanceSettings({})).toMatchObject({
      theme: "system",
      accentColor: "#1A66E0",
      wallpaper: HOMEIO_WALLPAPER,
    });
  });

  it("moves the old default orange accent to the new default", () => {
    expect(sanitizeAppearanceSettings({ accentColor: "#FF6000" }).accentColor).toBe("#1A66E0");
    expect(sanitizeAppearanceSettings({ accentColor: "#ff6000" }).accentColor).toBe("#1A66E0");
  });

  it("keeps an accent the user picked", () => {
    expect(sanitizeAppearanceSettings({ accentColor: "#7C4DDB" }).accentColor).toBe(
      "#7C4DDB",
    );
  });

  it("clamps radius values into the supported range", () => {
    expect(
      sanitizeAppearanceSettings({
        radius: APPEARANCE_RADIUS_MIN - 10,
      }).radius,
    ).toBe(APPEARANCE_RADIUS_MIN);

    expect(
      sanitizeAppearanceSettings({
        radius: APPEARANCE_RADIUS_MAX + 10,
      }).radius,
    ).toBe(APPEARANCE_RADIUS_MAX);

    expect(
      sanitizeAppearanceSettings({
        radius: "12",
      }).radius,
    ).toBe(DEFAULT_APPEARANCE_SETTINGS.radius);
  });

  it("keeps a valid weather location and drops invalid ones", () => {
    expect(
      sanitizeAppearanceSettings({
        weatherLocation: { latitude: 36.75, longitude: 3.06, city: " Algiers ", country: "DZ" },
      }).weatherLocation,
    ).toEqual({ latitude: 36.75, longitude: 3.06, city: "Algiers", country: "DZ" });

    expect(sanitizeAppearanceSettings({}).weatherLocation).toBeNull();
    expect(
      sanitizeAppearanceSettings({ weatherLocation: { latitude: 91, longitude: 0 } }).weatherLocation,
    ).toBeNull();
    expect(
      sanitizeAppearanceSettings({ weatherLocation: { latitude: "36", longitude: 3 } }).weatherLocation,
    ).toBeNull();
  });
});

describe("resolveTheme", () => {
  it("follows the browser for the system theme", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
  });

  it("ignores the browser for an explicit theme", () => {
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
  });
});

describe("resolveWallpaperSrc", () => {
  it("swaps the Homeio wallpaper to its dark version in dark mode", () => {
    expect(resolveWallpaperSrc(HOMEIO_WALLPAPER, "dark")).toBe("/images/wallpaper-dark.jpg");
    expect(resolveWallpaperSrc(HOMEIO_WALLPAPER, "light")).toBe(HOMEIO_WALLPAPER);
  });

  it("leaves other wallpapers alone", () => {
    expect(resolveWallpaperSrc("/images/3.jpg", "dark")).toBe("/images/3.jpg");
  });
});

describe("desktopAppsEnabled", () => {
  it("is off unless saved as true", () => {
    expect(sanitizeAppearanceSettings({}).desktopAppsEnabled).toBe(false);
    expect(sanitizeAppearanceSettings({ desktopAppsEnabled: "yes" }).desktopAppsEnabled).toBe(false);
    expect(sanitizeAppearanceSettings({ desktopAppsEnabled: true }).desktopAppsEnabled).toBe(true);
  });
});

describe("home screen order", () => {
  it("keeps known widgets once and lists every widget in the order", () => {
    const s = sanitizeAppearanceSettings({ widgetOrder: ["network", "bogus", "network"], hiddenWidgets: ["apps", "x", "apps"] });
    expect(s.widgetOrder).toEqual(["network", "storage", "system", "apps", "backup", "uptime"]);
    expect(s.hiddenWidgets).toEqual(["apps"]);
  });

  it("caps app ids and drops junk", () => {
    const s = sanitizeAppearanceSettings({ desktopAppOrder: ["a", 3, "", "a", "b".repeat(201), "c"] });
    expect(s.desktopAppOrder).toEqual(["a", "c"]);
  });

  it("puts saved ids first and new ones after", () => {
    expect(orderBy(["x", "a", "b", "new"], ["b", "a", "gone"], (id) => id)).toEqual(["b", "a", "x", "new"]);
  });

  it("moves forward after the target and backward before it", () => {
    expect(moveOver(["A", "B", "C", "D"], "A", "C")).toEqual(["B", "C", "A", "D"]);
    expect(moveOver(["A", "B", "C", "D"], "D", "B")).toEqual(["A", "D", "B", "C"]);
    expect(moveOver(["A", "B"], "A", "A")).toEqual(["A", "B"]);
  });
});
