import type { HomeioIconName } from "@/components/icons/icon-assets";
import type { InstalledApp, StoreAppSummary, StoreCatalogSource } from "@/lib/shared/contracts/apps";
import { isStoreOperationActiveStatus } from "@/lib/shared/store-operations";
import { autoAppUrl } from "@/lib/shared/app-address";
import type { AppOperationState } from "@/modules/apps/hooks/useStoreActions";

/** Where the App Store window is. An open app page sits on top of any of these. */
export type StoreView =
  | { kind: "discover" }
  | { kind: "installed" }
  | { kind: "updates" }
  | { kind: "all" }
  | { kind: "category"; name: string }
  | { kind: "sources" }
  | { kind: "custom" };

export function isSameView(a: StoreView, b: StoreView) {
  if (a.kind !== b.kind) return false;
  return a.kind !== "category" || (b.kind === "category" && a.name === b.name);
}

const CATEGORY_ICONS: Record<string, HomeioIconName> = {
  media: "category-media",
  entertainment: "category-media",
  "files & sync": "category-files",
  files: "category-files",
  cloud: "category-files",
  home: "category-home",
  "home automation": "category-home",
  networking: "category-networking",
  network: "category-networking",
  security: "category-security",
  developer: "category-developer",
  "developer tools": "category-developer",
  productivity: "category-productivity",
  ai: "category-ai",
  finance: "category-finance",
  social: "category-social",
  chat: "category-social",
};

export function categoryIcon(name: string): HomeioIconName {
  return CATEGORY_ICONS[name.trim().toLowerCase()] ?? "apps";
}

export function isOperationBusy(operation: AppOperationState | undefined) {
  return Boolean(operation && isStoreOperationActiveStatus(operation.status));
}

/** The tag of an image reference, or null when it has none. */
export function imageTag(image: string | null | undefined): string | null {
  if (!image) return null;
  const lastSlash = image.lastIndexOf("/");
  const lastColon = image.lastIndexOf(":");
  return lastColon > lastSlash ? image.slice(lastColon + 1) || null : null;
}

/**
 * Prefer the link the operator saved. The automatic one is built from the
 * browser's own location, which is wrong behind a reverse proxy or tunnel.
 */
export function appWebUrl(
  app: Pick<StoreAppSummary, "id" | "webUiPort">,
  installed?: Pick<InstalledApp, "webUiUrl" | "webUiPort"> | null,
) {
  const saved = installed?.webUiUrl?.trim();
  if (saved) return saved;
  const port = installed?.webUiPort ?? app.webUiPort;
  if (!port) return null;
  return autoAppUrl(app.id, port);
}

/** The address an app answers on, without the scheme, for reading. */
export function webAddressLabel(url: string | null) {
  return url ? url.replace(/^https?:\/\//, "").replace(/\/$/, "") : null;
}

/** Weeks since the epoch, so "Featured this week" changes on its own. */
export function weekNumber(date: Date) {
  return Math.floor(date.getTime() / (7 * 24 * 60 * 60 * 1000));
}

/** Picked apps first, then the others turned by the week so the rest gets a turn. */
export function pickedThenTurned<T>(apps: T[], picked: T[], week: number) {
  const first = picked.filter((app) => apps.includes(app));
  const rest = apps.filter((app) => !first.includes(app));
  const start = rest.length > 0 ? week % rest.length : 0;
  return [...first, ...rest.slice(start), ...rest.slice(0, start)];
}

export function matchesSearch(app: StoreAppSummary, query: string) {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return (
    app.name.toLowerCase().includes(needle) ||
    app.description.toLowerCase().includes(needle) ||
    app.tagline?.toLowerCase().includes(needle) ||
    app.categories.some((category) => category.toLowerCase().includes(needle))
  );
}

/** The apps a search finds, those with the words in their name first. */
export function searchApps<T extends StoreAppSummary>(apps: T[], query: string) {
  const needle = query.trim().toLowerCase();
  const rank = (app: T) => {
    const at = app.name.toLowerCase().indexOf(needle);
    return at === -1 ? 2 : Math.min(at, 1);
  };
  return apps.filter((app) => matchesSearch(app, query)).sort((a, b) => rank(a) - rank(b));
}

export function sourceTag(source: Pick<StoreCatalogSource, "kind">) {
  return source.kind === "official" ? "Official" : "Community";
}

export function formatSynced(source: Pick<StoreCatalogSource, "enabled" | "status" | "lastSyncedAt">, now = new Date()) {
  if (!source.enabled) return "Paused";
  if (source.status === "syncing") return "Syncing…";
  if (source.status === "error") return "Couldn’t sync";
  // The bundled catalogue carries the epoch: the server doesn't know when it was fetched.
  const synced = source.lastSyncedAt ? new Date(source.lastSyncedAt).getTime() : 0;
  if (!synced) return source.status === "ready" ? "Ready" : "Not synced yet";
  const minutes = Math.max(0, Math.round((now.getTime() - synced) / 60_000));
  if (minutes < 1) return "Synced just now";
  if (minutes < 60) return `Synced ${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `Synced ${hours} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "Synced yesterday" : `Synced ${days} days ago`;
}

export type InstallStep = {
  label: string;
  detail: string;
  state: "done" | "now" | "later";
};

// The steps the server reports for an install or an update, in order. An
// update also starts by writing the new compose file, which reads the same.
const STEP_ORDER = ["render", "pull-images", "compose-up", "health-check"] as const;
const STEP_ALIASES: Record<string, (typeof STEP_ORDER)[number]> = {
  queued: "render",
  render: "render",
  "load-installed-compose": "render",
  "load-store-compose": "render",
  "write-compose": "render",
  "pull-images": "pull-images",
  "compose-up": "compose-up",
  "health-check": "health-check",
};

export function installSteps(operation: Pick<AppOperationState, "step" | "progressPercent">, appName: string): InstallStep[] {
  const current = STEP_ALIASES[operation.step] ?? "render";
  const currentIndex = STEP_ORDER.indexOf(current);
  // Pulling runs from 15% to 80% of the whole operation.
  const pulled = Math.min(100, Math.max(0, Math.round(((operation.progressPercent - 15) / 65) * 100)));
  const steps: Omit<InstallStep, "state">[] = [
    { label: "Prepared the settings", detail: "Ports, folders and variables" },
    {
      label: "Downloading images",
      detail: current === "pull-images" ? `${pulled}% downloaded` : "From the image registry",
    },
    { label: "Starting the containers", detail: "docker compose up" },
    { label: `Starting ${appName}`, detail: "Then you can open it" },
  ];
  return steps.map((step, index) => ({
    ...step,
    label: index === 0 && currentIndex === 0 ? "Preparing the settings" : step.label,
    state: index < currentIndex ? "done" : index === currentIndex ? "now" : "later",
  }));
}

export type FailedStep = { label: string; detail: string; failed: boolean };

/** The steps up to the one an install failed in, as on the "Install failed" board. */
export function failedSteps(failedAt: string | undefined, appName: string, why: string): FailedStep[] {
  const index = STEP_ORDER.indexOf(STEP_ALIASES[failedAt ?? ""] ?? "render");
  const steps = [
    { label: "Prepared the settings", detail: "Ports, folders and variables" },
    { label: "Downloaded images", detail: "From the image registry" },
    { label: "Started the containers", detail: "docker compose up" },
    { label: `Starting ${appName}`, detail: why },
  ];
  const failing = ["Preparing the settings", "Downloading images", "Starting the containers", `Starting ${appName}`];
  return steps.slice(0, index + 1).map((step, at) =>
    at === index ? { label: failing[at], detail: why, failed: true } : { ...step, failed: false },
  );
}

/**
 * A failure caused by a host port someone else holds: Homeio's own check names
 * the app, Docker's refusal only names the port.
 */
export function portConflict(message: string | null | undefined): { port: number; owner: string | null } | null {
  if (!message) return null;
  const ours = /webUiPort (\d+) is already used by "([^"]+)"/.exec(message);
  if (ours) return { port: Number(ours[1]), owner: ours[2] };
  const docker = /:(\d+)\b[^\n]*?(?:port is already allocated|address already in use)/i.exec(message);
  return docker ? { port: Number(docker[1]), owner: null } : null;
}

/** The first port after `port` that no installed app publishes. */
export function nextFreePort(port: number, taken: Iterable<number>) {
  const used = new Set(taken);
  let next = port + 1;
  while (used.has(next) && next < 65535) next += 1;
  return next;
}

// All in the Homeio store: a starter it lacks (AdGuard Home) let the alphabet pick "13ft Ladder".
const STARTERS = ["jellyfin", "immich", "nextcloud", "homeassistant", "vaultwarden", "uptime-kuma"];
const TILES = 6;

/** Well-known starters first, as on the canvas, then the catalog's own picks, then anything. */
export function pickStarters(apps: StoreAppSummary[], recommended: string[]): StoreAppSummary[] {
  const pool = apps.filter((app) => app.status === "not_installed");
  const squash = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
  const find = (id: string) => pool.find((app) => app.id === id || squash(app.id) === squash(id) || squash(app.name) === squash(id));
  const chosen: StoreAppSummary[] = [];
  for (const id of [...STARTERS, ...recommended]) {
    const app = find(id);
    if (app && !chosen.includes(app)) chosen.push(app);
    if (chosen.length === TILES) return chosen;
  }
  for (const app of pool) {
    if (chosen.length === TILES) break;
    if (!chosen.includes(app)) chosen.push(app);
  }
  return chosen;
}
