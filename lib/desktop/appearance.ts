export type DesktopTheme = "dark" | "light" | "system"
export type DesktopIconSize = "small" | "medium" | "large"
export type DesktopFontSize = "compact" | "default" | "large" | "extra-large"
export type DockPosition = "bottom" | "left" | "right"
export type DesktopGlassStyle = "clear" | "tinted"

export type WallpaperOption = {
  id: string
  name: string
  src: string
}

export type AccentColorOption = {
  name: string
  value: string
}

export type RadiusPreset = {
  name: string
  value: number
  description: string
}

export type AppearanceSettings = {
  theme: DesktopTheme
  accentColor: string
  wallpaper: string
  radius: number
  glassStyle: DesktopGlassStyle
  iconSize: DesktopIconSize
  fontSize: DesktopFontSize
  animationsEnabled: boolean
  dockPosition: DockPosition
}

export const APPEARANCE_CHANGED_EVENT = "desktop.appearance.changed"
export const APPEARANCE_RADIUS_MIN = 2
export const APPEARANCE_RADIUS_MAX = 24
export const DEFAULT_APPEARANCE_RADIUS = 12

export const ACCENT_COLORS: AccentColorOption[] = [
  { name: "Blue", value: "#1A66E0" },
  { name: "Teal", value: "oklch(0.72 0.14 190)" },
  { name: "Green", value: "oklch(0.72 0.18 155)" },
  { name: "Amber", value: "oklch(0.78 0.15 80)" },
  { name: "Rose", value: "oklch(0.65 0.2 10)" },
  { name: "Violet", value: "oklch(0.6 0.2 300)" },
]

/** The accent every install had before the v2 redesign. A saved value equal to
 *  it was never a choice the user made, so it moves to the new default. */
const PREVIOUS_DEFAULT_ACCENT = "#FF6000"

/** Homeio's own wallpaper has a light and a dark version and follows the theme.
 *  It is stored as the light path; resolveWallpaperSrc swaps in the dark one. */
export const HOMEIO_WALLPAPER = "/images/wallpaper-light.jpg"
const HOMEIO_WALLPAPER_DARK = "/images/wallpaper-dark.jpg"

export const WALLPAPER_OPTIONS: WallpaperOption[] = [
  { id: "wallpaper-homeio", name: "Homeio", src: HOMEIO_WALLPAPER },
  ...Array.from({ length: 21 }).map((_, index) => {
    const imageNumber = index + 1
    return {
      id: `wallpaper-${imageNumber}`,
      name: `Wallpaper ${imageNumber}`,
      src: `/images/${imageNumber}.jpg`,
    }
  }),
  { id: "wallpaper-classic", name: "Classic", src: "/images/wallpaper.jpg" },
]

export const RADIUS_PRESETS: RadiusPreset[] = [
  { name: "Sharp", value: 4, description: "Squared corners" },
  { name: "Default", value: DEFAULT_APPEARANCE_RADIUS, description: "Balanced corners" },
  { name: "Soft", value: 20, description: "Rounder panels" },
]

export const DEFAULT_APPEARANCE_SETTINGS: AppearanceSettings = {
  theme: "system",
  accentColor: ACCENT_COLORS[0].value,
  wallpaper: WALLPAPER_OPTIONS[0].src,
  radius: DEFAULT_APPEARANCE_RADIUS,
  glassStyle: "clear",
  iconSize: "medium",
  fontSize: "default",
  animationsEnabled: true,
  dockPosition: "bottom",
}

const desktopThemes: DesktopTheme[] = ["dark", "light", "system"]
const iconSizes: DesktopIconSize[] = ["small", "medium", "large"]
const fontSizes: DesktopFontSize[] = ["compact", "default", "large", "extra-large"]
const dockPositions: DockPosition[] = ["bottom", "left", "right"]
const accentValues = new Set(ACCENT_COLORS.map((c) => c.value))
const wallpaperValues = new Set(WALLPAPER_OPTIONS.map((w) => w.src))

export const AUTO_ACCENT_VALUE = "auto"

function isDesktopTheme(value: unknown): value is DesktopTheme {
  return typeof value === "string" && desktopThemes.includes(value as DesktopTheme)
}

function isIconSize(value: unknown): value is DesktopIconSize {
  return typeof value === "string" && iconSizes.includes(value as DesktopIconSize)
}

function isFontSize(value: unknown): value is DesktopFontSize {
  return typeof value === "string" && fontSizes.includes(value as DesktopFontSize)
}

function isDockPosition(value: unknown): value is DockPosition {
  return typeof value === "string" && dockPositions.includes(value as DockPosition)
}

function sanitizeRadius(value: unknown) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return DEFAULT_APPEARANCE_SETTINGS.radius
  }

  return Math.min(
    APPEARANCE_RADIUS_MAX,
    Math.max(APPEARANCE_RADIUS_MIN, Math.round(value)),
  )
}

export function sanitizeAppearanceSettings(input: unknown): AppearanceSettings {
  const raw = (input ?? {}) as Partial<AppearanceSettings>
  const value =
    typeof raw.accentColor === "string" &&
    raw.accentColor.toUpperCase() === PREVIOUS_DEFAULT_ACCENT
      ? { ...raw, accentColor: DEFAULT_APPEARANCE_SETTINGS.accentColor }
      : raw

  return {
    theme: isDesktopTheme(value.theme) ? value.theme : DEFAULT_APPEARANCE_SETTINGS.theme,
    accentColor:
      value.accentColor === AUTO_ACCENT_VALUE ||
      (typeof value.accentColor === "string" && accentValues.has(value.accentColor))
        ? value.accentColor
        : DEFAULT_APPEARANCE_SETTINGS.accentColor,
    wallpaper:
      typeof value.wallpaper === "string" && wallpaperValues.has(value.wallpaper)
        ? value.wallpaper
        : DEFAULT_APPEARANCE_SETTINGS.wallpaper,
    radius: sanitizeRadius(value.radius),
    glassStyle:
      value.glassStyle === "clear" || value.glassStyle === "tinted"
        ? value.glassStyle
        : DEFAULT_APPEARANCE_SETTINGS.glassStyle,
    iconSize: isIconSize(value.iconSize) ? value.iconSize : DEFAULT_APPEARANCE_SETTINGS.iconSize,
    fontSize: isFontSize(value.fontSize) ? value.fontSize : DEFAULT_APPEARANCE_SETTINGS.fontSize,
    animationsEnabled:
      typeof value.animationsEnabled === "boolean"
        ? value.animationsEnabled
        : DEFAULT_APPEARANCE_SETTINGS.animationsEnabled,
    dockPosition: isDockPosition(value.dockPosition)
      ? value.dockPosition
      : DEFAULT_APPEARANCE_SETTINGS.dockPosition,
  }
}

/** "system" follows the browser; pass the media query result in so this stays
 *  usable on the server, where there is no browser to ask. */
export function resolveTheme(theme: DesktopTheme, prefersDark: boolean): "light" | "dark" {
  if (theme === "system") return prefersDark ? "dark" : "light"
  return theme
}

export function resolveWallpaperSrc(wallpaper: string, resolvedTheme: "light" | "dark") {
  if (wallpaper === HOMEIO_WALLPAPER && resolvedTheme === "dark") {
    return HOMEIO_WALLPAPER_DARK
  }
  return wallpaper
}

export function dispatchAppearanceChangedEvent() {
  if (typeof window === "undefined") return
  window.dispatchEvent(new Event(APPEARANCE_CHANGED_EVENT))
}
