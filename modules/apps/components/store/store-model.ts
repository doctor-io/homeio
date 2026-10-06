import type { HomeioIconName } from "@/components/icons/icon-assets";
import type { InstalledApp, StoreAppSummary, StoreCatalogSource } from "@/lib/shared/contracts/apps";
import { isStoreOperationActiveStatus } from "@/lib/shared/store-operations";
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
  app: Pick<StoreAppSummary, "webUiPort">,
  installed?: Pick<InstalledApp, "webUiUrl" | "webUiPort"> | null,
) {
  const saved = installed?.webUiUrl?.trim();
  if (saved) return saved;
  const port = installed?.webUiPort ?? app.webUiPort;
  if (!port) return null;
  const protocol = typeof window !== "undefined" ? window.location.protocol : "http:";
  const hostname = typeof window !== "undefined" ? window.location.hostname : "localhost";
  return `${protocol}//${hostname}:${port}`;
}

/** The address an app answers on, without the scheme, for reading. */
export function webAddressLabel(url: string | null) {
  return url ? url.replace(/^https?:\/\//, "").replace(/\/$/, "") : null;
}

/** Weeks since the epoch, so "Featured this week" changes on its own. */
export function weekNumber(date: Date) {
  return Math.floor(date.getTime() / (7 * 24 * 60 * 60 * 1000));
}

export function matchesSearch(app: StoreAppSummary, query: string) {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return (
    app.name.toLowerCase().includes(needle) ||
    app.description.toLowerCase().includes(needle) ||
    app.categories.some((category) => category.toLowerCase().includes(needle))
  );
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
