import type { InstalledApp, StoreOperationAction } from "@/lib/shared/contracts/apps";

export type AppStatusTone = "ok" | "neutral" | "info" | "warn" | "danger";

export type AppStatusView = {
  tone: AppStatusTone;
  label: string;
  /** Counts toward "running" in the launcher filter and the Apps widget. */
  running: boolean;
  /** Belongs in the launcher's "Needs attention" filter. */
  attention: boolean;
};

const OPERATION_LABELS: Record<StoreOperationAction, string> = {
  install: "Installing…",
  update: "Updating…",
  redeploy: "Redeploying…",
  uninstall: "Removing…",
  start: "Starting…",
  stop: "Stopping…",
  restart: "Restarting…",
  "check-updates": "Checking for updates…",
  adopt: "Taking over…",
};

/**
 * One status per app for the launcher, the widgets and the taskbar, using the
 * Kit's chip colours: green running, grey stopped on purpose, blue busy,
 * amber restarting, red crashed or unhealthy.
 */
export function appStatusView(
  app: Pick<InstalledApp, "status" | "condition"> & {
    activeOperation?: Pick<NonNullable<InstalledApp["activeOperation"]>, "action" | "status"> | null;
  },
): AppStatusView {
  const operation = app.activeOperation;
  if (operation && (operation.status === "queued" || operation.status === "running")) {
    return { tone: "info", label: OPERATION_LABELS[operation.action] ?? "Working…", running: false, attention: false };
  }

  const condition = app.condition?.condition ?? app.status;
  const exitCode = app.condition?.exitCode ?? null;

  switch (condition) {
    case "running":
      return { tone: "ok", label: "Running", running: true, attention: false };
    case "starting":
      return { tone: "info", label: "Starting", running: true, attention: false };
    case "unhealthy":
      return { tone: "danger", label: "Unhealthy", running: true, attention: true };
    case "restarting":
      return { tone: "warn", label: "Restarting", running: false, attention: true };
    case "partial":
      return { tone: "warn", label: "Partly running", running: true, attention: true };
    case "paused":
      return { tone: "neutral", label: "Paused", running: false, attention: false };
    case "crashed":
      return {
        tone: "danger",
        label: exitCode === null ? "Crashed" : `Crashed (${exitCode})`,
        running: false,
        attention: true,
      };
    case "created":
      return { tone: "neutral", label: "Never started", running: false, attention: false };
    case "stopped":
      return { tone: "neutral", label: "Stopped", running: false, attention: false };
    default:
      return { tone: "neutral", label: "Unknown", running: false, attention: false };
  }
}

const DOWN = ["stopped", "paused", "crashed", "created"];

/** Nothing answers at the app's address: opening it would only show the browser's error page. */
export function isAppDown(app: { status: string; condition?: InstalledApp["condition"] }) {
  // An installed app carries one status for all its containers; a container of its own, only its condition.
  return DOWN.includes(app.status === "unmanaged" ? (app.condition?.condition ?? "") : app.status);
}
