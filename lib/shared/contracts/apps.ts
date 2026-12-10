import type { AppConditionSummary } from "@/lib/shared/app-condition";

export type StoreOperationAction =
  | "install"
  | "update"
  | "redeploy"
  | "uninstall"
  | "start"
  | "stop"
  | "restart"
  | "check-updates"
  /** Take over a container Homeio did not deploy. */
  | "adopt";

export type StoreOperationStatus = "queued" | "running" | "success" | "error";

export type StoreOperation = {
  id: string;
  appId: string;
  action: StoreOperationAction;
  status: StoreOperationStatus;
  progressPercent: number;
  currentStep: string;
  errorMessage: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  updatedAt: string;
};

export type InstalledAppActiveOperation = Pick<
  StoreOperation,
  "id" | "action" | "status" | "progressPercent" | "currentStep" | "updatedAt"
>;

export type InstalledApp = {
  id: string;
  name: string;
  stackName: string;
  composePath: string;
  webUiPort?: number | null;
  /** Operator-set link for this app. Null means "build the default from the browser location". */
  webUiUrl?: string | null;
  containerName?: string | null;
  logoUrl?: string | null;
  status: "running" | "partial" | "paused" | "stopped" | "unknown";
  /** Finer than status: a clean stop vs a crash, a restart loop, a failing health check. */
  condition?: AppConditionSummary | null;
  activeOperation?: InstalledAppActiveOperation | null;
  updatedAt: string;
};

export type InstalledStackStatus =
  | "installed"
  | "not_installed"
  | "installing"
  | "error"
  | "updating"
  | "uninstalling";

export type StoreAppEnvDefinition = {
  name: string;
  label?: string;
  description?: string;
  default?: string;
};

export const CUSTOM_STORE_SOURCE_ID = "custom";

export type StoreCatalogSourceKind = "official" | "remote";
export type StoreAppSourceKind = StoreCatalogSourceKind | "custom";
export type StoreCatalogSourceStatus = "ready" | "syncing" | "error";

export type StoreCatalogCategory = {
  id: string;
  name: string;
  description: string;
  appCount: number;
  appCountBySource: Record<string, number>;
};

export type StoreCatalogSource = {
  id: string;
  name: string;
  url: string;
  kind: StoreCatalogSourceKind;
  enabled: boolean;
  status: StoreCatalogSourceStatus;
  sourcePath: string;
  suppressedAppIds: string[];
  addedAt: string;
  updatedAt: string;
  lastSyncedAt: string | null;
  lastError: string | null;
};

export type StoreCatalogSourceCreateRequest = {
  url: string;
  name?: string;
};

export type StoreCatalogSourceUpdateRequest = {
  enabled: boolean;
};

export type StoreAppSummary = {
  id: string;
  name: string;
  tagline?: string | null;
  description: string;
  platform: string;
  categories: string[];
  logoUrl: string | null;
  /**
   * First screenshot, carried on the summary so the storefront can render a
   * hero card without fetching every app's detail. The full list stays on
   * StoreAppDetail — a catalog of a few hundred apps should not ship every
   * screenshot URL it has.
   */
  heroImageUrl: string | null;
  repositoryUrl: string;
  stackFile: string;
  status: InstalledStackStatus;
  webUiPort: number | null;
  updateAvailable: boolean;
  installedImage?: string | null;
  image?: string | null;
  sourceId: string;
  sourceName: string;
  sourceKind: StoreAppSourceKind;
};

export type StoreAppDetail = StoreAppSummary & {
  note: string;
  env: StoreAppEnvDefinition[];
  screenshots: string[];
  installedConfig: InstalledStackConfig | null;
};

export type AppPublicAccess = "anyone" | "signed-in";

export type InstalledStackConfig = {
  appId: string;
  templateName: string;
  stackName: string;
  composePath: string;
  status: InstalledStackStatus;
  webUiPort: number | null;
  webUiUrl: string | null;
  tunnelSubdomain: string | null;
  /** Who can open it through the tunnel. */
  publicAccess?: AppPublicAccess;
  /** Requests a minute one address may send through the tunnel; null for no limit. */
  publicRateLimit?: number | null;
  /** Where the app keeps its data, fixed at install; null for apps from before that was recorded. */
  appDataRoot?: string | null;
  env: Record<string, string>;
  displayName: string | null;
  iconUrl: string | null;
  installedAt: string | null;
  updatedAt: string;
  isUpToDate: boolean;
  lastUpdateCheck: string | null;
};

export type DockerPullProgressDetail = {
  current: number;
  total: number;
  percent: number | null;
};

export type StoreOperationEventType =
  | "operation.started"
  | "operation.step"
  | "operation.pull.progress"
  | "operation.completed"
  | "operation.failed";

export type StoreOperationEvent = {
  type: StoreOperationEventType;
  operationId: string;
  appId: string;
  action: StoreOperationAction;
  status: StoreOperationStatus;
  timestamp: string;
  progressPercent: number;
  step: string;
  message?: string;
  image?: string;
  dockerStatus?: string;
  progressDetail?: DockerPullProgressDetail;
};
