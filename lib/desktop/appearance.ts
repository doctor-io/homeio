export type DesktopTheme = "dark" | "light" | "system"
export type DesktopFontSize = "compact" | "default" | "large" | "extra-large"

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

export type WeatherLocation = {
  latitude: number
  longitude: number
  city?: string
  country?: string
}

export type AppearanceSettings = {
  theme: DesktopTheme
  accentColor: string
  wallpaper: string
  radius: number
  fontSize: DesktopFontSize
  animationsEnabled: boolean
  /** Storage, system, apps, backup and network cards beside the windows. */
  widgetsEnabled: boolean
  /** Installed apps as icons on the desktop, like a tablet; hides the Apps widget. */
  desktopAppsEnabled: boolean
  /** App ids in the order set in "Edit home screen"; apps not listed follow. */
  desktopAppOrder: string[]
  /** Widget order on the desktop, every widget listed once. */
  widgetOrder: DesktopWidgetId[]
  /** Widgets taken off the desktop in "Edit home screen". */
  hiddenWidgets: DesktopWidgetId[]
  /** Server-wide weather location; null falls back to the browser's geolocation. */
  weatherLocation: WeatherLocation | null
}

export const DESKTOP_WIDGETS = ["storage", "system", "apps", "backup", "uptime", "network"] as const
export type DesktopWidgetId = (typeof DESKTOP_WIDGETS)[number]

export const APPEARANCE_CHANGED_EVENT = "desktop.appearance.changed"
export const APPEARANCE_RADIUS_MIN = 2
export const APPEARANCE_RADIUS_MAX = 24
export const DEFAULT_APPEARANCE_RADIUS = 12

export const ACCENT_COLORS: AccentColorOption[] = [
  { name: "Blue", value: "#1A66E0" },
  { name: "Violet", value: "#7C4DDB" },
  { name: "Green", value: "#16A34A" },
  { name: "Orange", value: "#E36A0B" },
  { name: "Red", value: "#D93A3A" },
  { name: "Graphite", value: "#4B515C" },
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
  fontSize: "default",
  animationsEnabled: true,
  widgetsEnabled: true,
  desktopAppsEnabled: false,
  desktopAppOrder: [],
  widgetOrder: [...DESKTOP_WIDGETS],
  hiddenWidgets: [],
  weatherLocation: null,
}

const desktopThemes: DesktopTheme[] = ["dark", "light", "system"]
const fontSizes: DesktopFontSize[] = ["compact", "default", "large", "extra-large"]
const accentValues = new Set(ACCENT_COLORS.map((c) => c.value))
const wallpaperValues = new Set(WALLPAPER_OPTIONS.map((w) => w.src))

/** Where an uploaded wallpaper is served; the name is a random UUID per upload. */
export const CUSTOM_WALLPAPER_PATH_PREFIX = "/api/v1/settings/wallpaper/"
const customWallpaperPattern = /^\/api\/v1\/settings\/wallpaper\/[0-9a-f-]{36}\.webp$/

export function isCustomWallpaper(value: string) {
  return customWallpaperPattern.test(value)
}

/** A small version for pickers: decoding two dozen 5K photos freezes the page. */
export function wallpaperThumbSrc(src: string) {
  if (isCustomWallpaper(src)) return `${src}?thumb=1`
  return src.replace(/^\/images\/([\w-]+)\.jpg$/, "/images/thumbs/$1.webp")
}

export const AUTO_ACCENT_VALUE = "auto"

function isDesktopTheme(value: unknown): value is DesktopTheme {
  return typeof value === "string" && desktopThemes.includes(value as DesktopTheme)
}

function isFontSize(value: unknown): value is DesktopFontSize {
  return typeof value === "string" && fontSizes.includes(value as DesktopFontSize)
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

function sanitizePlaceName(value: unknown) {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim().slice(0, 100)
  return trimmed || undefined
}

export function sanitizeWeatherLocation(input: unknown): WeatherLocation | null {
  if (!input || typeof input !== "object") return null
  const value = input as Record<string, unknown>
  const { latitude, longitude } = value
  if (typeof latitude !== "number" || !Number.isFinite(latitude) || latitude < -90 || latitude > 90) return null
  if (typeof longitude !== "number" || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) return null
  return {
    latitude,
    longitude,
    city: sanitizePlaceName(value.city),
    country: sanitizePlaceName(value.country),
  }
}

const widgetSet = new Set<string>(DESKTOP_WIDGETS)

/** Known widget ids, each once, in the order given. */
function widgetIds(value: unknown): DesktopWidgetId[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.filter((id): id is DesktopWidgetId => typeof id === "string" && widgetSet.has(id)))]
}

/** App ids are free-form (store ids, container:<id>), so only their shape and count are capped. */
function sanitizeAppOrder(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.filter((id): id is string => typeof id === "string" && id.length > 0 && id.length <= 200))].slice(0, 500)
}

/** Items in a saved order first, the rest after in their own order. */
export function orderBy<T>(items: T[], order: string[], idOf: (item: T) => string): T[] {
  const rank = new Map(order.map((id, index) => [id, index]))
  return items
    .map((item, index) => ({ item, index, rank: rank.get(idOf(item)) ?? order.length + index }))
    .sort((a, b) => a.rank - b.rank)
    .map(({ item }) => item)
}

/** Drag reordering: the dragged id lands where `over` is, after it when moving forward. */
export function moveOver<T>(order: T[], dragged: T, over: T): T[] {
  if (dragged === over || !order.includes(dragged) || !order.includes(over)) return order
  const target = order.indexOf(over)
  const next = order.filter((id) => id !== dragged)
  next.splice(target, 0, dragged)
  return next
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
      typeof value.wallpaper === "string" && (wallpaperValues.has(value.wallpaper) || isCustomWallpaper(value.wallpaper))
        ? value.wallpaper
        : DEFAULT_APPEARANCE_SETTINGS.wallpaper,
    radius: sanitizeRadius(value.radius),
    fontSize: isFontSize(value.fontSize) ? value.fontSize : DEFAULT_APPEARANCE_SETTINGS.fontSize,
    animationsEnabled:
      typeof value.animationsEnabled === "boolean"
        ? value.animationsEnabled
        : DEFAULT_APPEARANCE_SETTINGS.animationsEnabled,
    widgetsEnabled:
      typeof value.widgetsEnabled === "boolean"
        ? value.widgetsEnabled
        : DEFAULT_APPEARANCE_SETTINGS.widgetsEnabled,
    desktopAppsEnabled:
      typeof value.desktopAppsEnabled === "boolean"
        ? value.desktopAppsEnabled
        : DEFAULT_APPEARANCE_SETTINGS.desktopAppsEnabled,
    desktopAppOrder: sanitizeAppOrder(value.desktopAppOrder),
    widgetOrder: [...new Set([...widgetIds(value.widgetOrder), ...DESKTOP_WIDGETS])],
    hiddenWidgets: widgetIds(value.hiddenWidgets),
    weatherLocation: sanitizeWeatherLocation(value.weatherLocation),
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

/**
 * Both versions of a wallpaper as CSS variables, for the `dark:` variant to
 * pick from. The server does not know the theme: an image chosen in React was
 * the light one in its HTML, and a dark screen downloaded it for nothing.
 */
export function wallpaperVars(wallpaper: string) {
  return {
    "--wallpaper": `url('${resolveWallpaperSrc(wallpaper, "light")}')`,
    "--wallpaper-dark": `url('${resolveWallpaperSrc(wallpaper, "dark")}')`,
  }
}

export function dispatchAppearanceChangedEvent() {
  if (typeof window === "undefined") return
  window.dispatchEvent(new Event(APPEARANCE_CHANGED_EVENT))
}
