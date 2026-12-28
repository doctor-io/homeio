import { findAppForContainer } from "@/lib/client/monitor-utils";
import { parseDockerStatusLine, summarizeContainers, toContainerHealth } from "@/lib/shared/app-condition";
import type { InstalledApp, StoreAppSummary } from "@/lib/shared/contracts/apps";
import type { ContainerStats } from "@/lib/shared/contracts/docker";
import { appStatusView, type AppStatusView } from "@/modules/apps/lib/app-status";

export type MonitorTab = "overview" | "apps" | "network" | "disks" | "services" | "boot-history";

export const MONITOR_TABS: { id: MonitorTab; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "apps", label: "Apps" },
  { id: "network", label: "Network" },
  { id: "disks", label: "Disks" },
  { id: "services", label: "Services" },
  { id: "boot-history", label: "Boot history" },
];

export type MonitorRow = {
  key: string;
  kind: "app" | "container";
  name: string;
  logoUrl: string | null;
  app: InstalledApp | null;
  summary: StoreAppSummary | null;
  /** The container a terminal or a log opens on. */
  containerName: string | null;
  containerCount: number;
  status: AppStatusView;
  /** Docker's own line for the main container: "Up 3 days", "Exited (1) 2 minutes ago". */
  statusLine: string | null;
  cpu: number;
  memoryUsed: number;
  /** Bytes per second in and out, from the last two samples. */
  networkRate: number;
  ports: number[];
};

/** "Up 3 days (healthy)" → "3 days"; "Up About an hour" → "1 hour"; anything not up → null. */
export function upFor(statusLine: string | null | undefined) {
  if (!statusLine) return null;
  const match = /^Up\s+(.+?)(?:\s+\(.*\))?$/i.exec(statusLine.trim());
  if (!match) return null;
  return match[1]!
    .replace(/^About an? /i, "1 ")
    .replace(/^Less than a second$/i, "a moment")
    .replace(/^(\d+) seconds?$/i, "$1 s");
}

function containerStatus(container: ContainerStats): AppStatusView {
  const parsed = parseDockerStatusLine(container.status ?? "");
  const condition = summarizeContainers([
    { state: container.state, exitCode: parsed.exitCode, health: toContainerHealth(parsed.health) },
  ]);
  return appStatusView({ status: "unknown", condition, activeOperation: null });
}

/**
 * One row per installed app (its containers added up), then one per container
 * that belongs to no app. Network is a rate: the stream sends running totals,
 * so `rates` holds the difference between the last two.
 */
export function buildMonitorRows(input: {
  stats: ContainerStats[];
  apps: InstalledApp[];
  summaries: StoreAppSummary[];
  rates: Map<string, number>;
}): { apps: MonitorRow[]; containers: MonitorRow[] } {
  const summaryById = new Map(input.summaries.map((summary) => [summary.id, summary]));
  const byApp = new Map<string, ContainerStats[]>();
  for (const container of input.stats) {
    const app = findAppForContainer(container.name, input.apps);
    if (!app) continue;
    byApp.set(app.id, [...(byApp.get(app.id) ?? []), container]);
  }

  const appRows: MonitorRow[] = input.apps.map((app) => {
    const containers = byApp.get(app.id) ?? [];
    const summary = summaryById.get(app.id) ?? null;
    const main = containers.find((container) => container.name === app.containerName) ?? containers[0] ?? null;
    let status = appStatusView(app);
    if (status.tone === "ok" && summary?.updateAvailable) status = { ...status, tone: "info", label: "Update ready" };
    return {
      key: `app:${app.id}`,
      kind: "app",
      name: (app.name !== app.id ? app.name : null) ?? summary?.name ?? app.name,
      logoUrl: summary?.logoUrl ?? app.logoUrl ?? null,
      app,
      summary,
      containerName: app.containerName ?? main?.name ?? null,
      containerCount: containers.length,
      status,
      statusLine: main?.status ?? null,
      cpu: containers.reduce((sum, container) => sum + container.cpuPercent, 0),
      memoryUsed: containers.reduce((sum, container) => sum + container.memoryUsed, 0),
      networkRate: containers.reduce((sum, container) => sum + (input.rates.get(container.name) ?? 0), 0),
      ports: [...new Set(containers.flatMap((container) => (container.publishedPorts ?? []).map((entry) => entry.port)))].sort((a, b) => a - b),
    };
  });

  const containerRows: MonitorRow[] = input.stats.map((container) => {
    const app = findAppForContainer(container.name, input.apps);
    const summary = app ? summaryById.get(app.id) ?? null : null;
    return {
      key: `container:${container.id}`,
      kind: "container",
      name: container.name,
      logoUrl: summary?.logoUrl ?? app?.logoUrl ?? null,
      app: app ? input.apps.find((entry) => entry.id === app.id) ?? null : null,
      summary,
      containerName: container.name,
      containerCount: 1,
      status: containerStatus(container),
      statusLine: container.status ?? null,
      cpu: container.cpuPercent,
      memoryUsed: container.memoryUsed,
      networkRate: input.rates.get(container.name) ?? 0,
      ports: (container.publishedPorts ?? []).map((entry) => entry.port),
    };
  });

  const byCpu = (a: MonitorRow, b: MonitorRow) => b.cpu - a.cpu || a.name.localeCompare(b.name);
  return { apps: appRows.sort(byCpu), containers: containerRows.sort(byCpu) };
}

/** The title of the Overview: fine, or what isn't. */
export function healthTitle(input: { attention: MonitorRow[]; storagePercent: number | null; memoryPercent?: number | null; daemonDown: boolean }) {
  if (input.daemonDown) return "Docker isn’t answering";
  if (input.attention.length === 1) return `${input.attention[0]!.name} needs attention`;
  if (input.attention.length > 1) return `${input.attention.length} apps need attention`;
  if (input.storagePercent !== null && input.storagePercent >= 90) return "Storage is almost full";
  if (input.memoryPercent != null && input.memoryPercent >= 95) return "Memory is almost full";
  return "Everything’s fine";
}

export function formatRate(bytesPerSecond: number) {
  if (bytesPerSecond < 1) return "0 kB/s";
  if (bytesPerSecond < 1_000_000) return `${Math.max(1, Math.round(bytesPerSecond / 1000))} kB/s`;
  return `${(bytesPerSecond / 1_000_000).toFixed(1)} MB/s`;
}

export function formatMemory(bytes: number) {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  return `${Math.round(bytes / 1e6)} MB`;
}

/** "today at 03:04", "yesterday at 22:10", or the date. */
export function formatWhen(iso: string, now = new Date()) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const time = date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
  const days = Math.round(
    (new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() -
      new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()) /
      86_400_000,
  );
  if (days === 0) return `today at ${time}`;
  if (days === 1) return `yesterday at ${time}`;
  return `${date.toLocaleDateString(undefined, { day: "numeric", month: "short" })} at ${time}`;
}

/** "3 days 9 h", "5 h 12 min", "8 min". */
export function formatUptime(seconds: number) {
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  if (days > 0) return `${days} ${days === 1 ? "day" : "days"}${hours ? ` ${hours} h` : ""}`;
  if (hours > 0) return `${hours} h${minutes ? ` ${minutes} min` : ""}`;
  return `${minutes} min`;
}
