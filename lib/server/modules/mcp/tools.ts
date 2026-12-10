import "server-only";

import { desc, eq } from "drizzle-orm";
import { db } from "@/lib/server/db/drizzle";
import { appOperations } from "@/lib/server/db/schema";
import { findAppHealth } from "@/lib/server/modules/apps/health-repository";
import { listInstalledApps } from "@/lib/server/modules/apps/service";
import { findInstalledStackByAppId, listInstalledStacksFromDb } from "@/lib/server/modules/apps/stacks-repository";
import { detectLogLevel, readDockerContainerLogs } from "@/lib/server/modules/docker/logs";
import { getCloudflareTunnelStatus } from "@/lib/server/modules/integrations/cloudflare-tunnel-service";
import { getLocalTailscaleStatus } from "@/lib/server/modules/integrations/tailscale-status";
import { findStoreCatalogTemplateByAppId } from "@/lib/server/modules/store/catalog";
import { getSystemBackupsSnapshot } from "@/lib/server/modules/system/backup-service";
import { getSystemSecuritySettings } from "@/lib/server/modules/system/security-service";
import { getSystemSummary } from "@/lib/server/modules/system/summary-service";
import type { InstalledApp } from "@/lib/shared/contracts/apps";

// The five read-only tools an AI assistant gets (Settings › AI assistants).
// Every answer is a few short lines of plain text: the point is that an
// assistant learns what it needs in one call and a few hundred tokens, where
// SSH, logs and screenshots cost thousands. Nothing here changes the server,
// and nothing returns a secret (environment values are never shown).

export type McpTool = {
  name: string;
  description: string;
  inputSchema: { type: "object"; properties: Record<string, unknown>; required?: string[] };
  run: (args: Record<string, unknown>) => Promise<string>;
  /** What the activity log shows next to the tool name. */
  detail?: (args: Record<string, unknown>) => string | null;
};

export class McpToolError extends Error {}

const GB = 1024 ** 3;
const MAX_LOG_LINES = 200;
const MAX_LINE = 300;

const pct = (value: number | null | undefined) => (value == null ? "?" : `${Math.round(value)}%`);
const when = (iso: string | null | undefined) => (iso ? iso.slice(0, 16).replace("T", " ") : "never");
const cut = (text: string, max = MAX_LINE) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** Settled or "?": one slow or missing integration never fails the whole answer. */
async function settle<T>(promise: Promise<T>): Promise<T | null> {
  try {
    return await promise;
  } catch {
    return null;
  }
}

function describeStatus(app: InstalledApp) {
  const condition = app.condition?.condition;
  const exit = app.condition?.exitCode;
  if (condition && condition !== "running" && condition !== "stopped") {
    return `${condition}${exit != null ? ` (exit ${exit})` : ""}`;
  }
  return app.status;
}

export async function findApp(query: unknown) {
  const needle = typeof query === "string" ? query.trim().toLowerCase() : "";
  if (!needle) throw new McpToolError("Say which app: its id or name, as apps_list shows them.");
  const apps = await listInstalledApps();
  const app = apps.find((entry) => entry.id.toLowerCase() === needle || entry.name.toLowerCase() === needle);
  if (!app) {
    throw new McpToolError(`No installed app "${needle}". Installed: ${apps.map((entry) => entry.id).join(", ") || "none"}.`);
  }
  return app;
}

const overview: McpTool = {
  name: "homeio_overview",
  description: "How the server is doing: version, load, disk, apps, updates, security, remote access, backups. Start here.",
  inputSchema: { type: "object", properties: {} },
  async run() {
    const [summary, apps, stacks, security, tailscale, tunnel, backups] = await Promise.all([
      getSystemSummary(),
      settle(listInstalledApps()),
      settle(listInstalledStacksFromDb()),
      settle(getSystemSecuritySettings()),
      settle(getLocalTailscaleStatus()),
      settle(getCloudflareTunnelStatus()),
      settle(getSystemBackupsSnapshot()),
    ]);
    const days = Math.floor(summary.host.uptimeSeconds / 86_400);
    const hours = Math.floor((summary.host.uptimeSeconds % 86_400) / 3600);
    const free =
      summary.storage.totalBytes && summary.storage.usedBytes != null
        ? ` (${Math.round((summary.storage.totalBytes - summary.storage.usedBytes) / GB)} GB free)`
        : "";
    const temp = summary.cpu.temperatureCelsius != null ? ` · ${Math.round(summary.cpu.temperatureCelsius)} °C` : "";
    const list = apps ?? [];
    const running = list.filter((app) => app.status === "running").length;
    const attention = list.filter((app) => ["crashed", "restarting", "unhealthy", "partial"].includes(app.condition?.condition ?? ""));
    const updates = (stacks ?? []).filter((stack) => stack.isUpToDate === false).length;
    const lastBackup = backups?.backups.find((backup) => backup.status === "completed");

    const lines = [
      `Homeio ${summary.host.version} on ${summary.host.hostname} · up ${days}d ${hours}h`,
      `CPU ${pct(summary.cpu.usagePercent)} · memory ${pct(summary.memory.usagePercent)} · disk ${pct(summary.storage.usagePercent)}${free}${temp}`,
      `Apps: ${list.length} installed, ${running} running${attention.length ? `, needs attention: ${attention.map((app) => `${app.id} (${describeStatus(app)})`).join(", ")}` : ""} · ${updates} with an update`,
      security
        ? `Firewall ${security.firewallEnabled ? `on (incoming ${security.firewallIncomingPolicy})` : "off"} · intrusion ban ${security.fail2banEnabled ? `on (${security.fail2banMaxRetries} tries)` : "off"}`
        : "Firewall: unknown",
      `Tailscale ${tailscale ? (tailscale.connected ? `connected${tailscale.dnsName ? ` as ${tailscale.dnsName}` : ""}` : tailscale.installed ? "not connected" : "not installed") : "unknown"} · Cloudflare tunnel ${tunnel ? (tunnel.running ? "running" : tunnel.installed ? "stopped" : "not set up") : "unknown"}`,
      backups
        ? `Backups ${backups.settings.enabled ? `${backups.settings.frequency} at ${backups.settings.time}` : "by hand"} · last ${lastBackup ? `${when(lastBackup.createdAt)} (${Math.round(lastBackup.sizeBytes / 1024 ** 2)} MB)` : "none"}`
        : "Backups: unknown",
    ];
    return lines.join("\n");
  },
};

const appsList: McpTool = {
  name: "apps_list",
  description: "Installed apps, one line each: id, name, state, web port, update.",
  inputSchema: { type: "object", properties: {} },
  async run() {
    const [apps, stacks] = await Promise.all([listInstalledApps(), settle(listInstalledStacksFromDb())]);
    if (apps.length === 0) return "No apps installed.";
    const upToDate = new Map((stacks ?? []).map((stack) => [stack.appId, stack.isUpToDate]));
    return apps
      .map((app) =>
        [
          app.id,
          app.name,
          describeStatus(app),
          app.webUiPort ? `port ${app.webUiPort}` : "no web page",
          upToDate.get(app.id) === false ? "update ready" : "up to date",
        ].join(" · "),
      )
      .join("\n");
  },
};

const appInfo: McpTool = {
  name: "app_info",
  description: "One app in detail: state, address, data folder, restarts, last operation, store source. No secrets.",
  inputSchema: { type: "object", properties: { app: { type: "string", description: "App id or name" } }, required: ["app"] },
  detail: (args) => (typeof args.app === "string" ? args.app : null),
  async run(args) {
    const app = await findApp(args.app);
    const [stack, health, template, operation] = await Promise.all([
      settle(findInstalledStackByAppId(app.id)),
      settle(findAppHealth(app.id)),
      settle(findStoreCatalogTemplateByAppId(app.id)),
      settle(db.select().from(appOperations).where(eq(appOperations.appId, app.id)).orderBy(desc(appOperations.updatedAt)).limit(1)),
    ]);
    const last = operation?.[0];
    const lines = [
      `${app.name} (${app.id}) · ${describeStatus(app)}${app.containerName ? ` · container ${app.containerName}` : ""}`,
      `Web: ${app.webUiUrl ?? (app.webUiPort ? `port ${app.webUiPort}` : "none")}`,
      `Data: ${stack?.appDataRoot ?? "not recorded"} · compose ${stack?.composePath ?? app.composePath}`,
      stack ? `Installed ${when(stack.installedAt)} · ${stack.isUpToDate === false ? "update ready" : "up to date"} (checked ${when(stack.lastUpdateCheck)})` : null,
      stack && Object.keys(stack.env).length ? `Settings (names only): ${Object.keys(stack.env).join(", ")}` : null,
      health ? `Auto-heal: ${health.policy} · state ${health.state} · ${health.restartCount} restarts in ${health.windowMinutes} min window` : null,
      last
        ? `Last operation: ${last.action} ${last.status} ${when(last.updatedAt.toISOString())}${last.status === "error" ? ` at ${last.currentStep}: ${cut(last.errorMessage ?? "no message", 200)}` : ""}`
        : "Last operation: none",
      `Store: ${template ? `${template.name}${template.image ? ` · image ${template.image}` : ""}` : "not in the current sources"}`,
    ];
    return lines.filter(Boolean).join("\n");
  },
};

const appLogs: McpTool = {
  name: "app_logs",
  description: "Recent log lines of an app, newest last. only_errors keeps errors and warnings.",
  inputSchema: {
    type: "object",
    properties: {
      app: { type: "string", description: "App id or name" },
      lines: { type: "integer", description: `How many lines, up to ${MAX_LOG_LINES}`, default: 50 },
      only_errors: { type: "boolean", default: false },
    },
    required: ["app"],
  },
  detail: (args) => [args.app, args.only_errors ? "errors only" : null].filter(Boolean).join(" · ") || null,
  async run(args) {
    const app = await findApp(args.app);
    if (!app.containerName) throw new McpToolError(`${app.id} has no running container to read logs from.`);
    const wanted = Math.min(MAX_LOG_LINES, Math.max(1, Number(args.lines) || 50));
    const onlyErrors = args.only_errors === true;
    // Errors are rare: read further back so asking for 20 of them finds some.
    const all = await readDockerContainerLogs(app.containerName, onlyErrors ? 2000 : wanted);
    const kept = onlyErrors
      ? all.filter((line) => {
          const level = detectLogLevel(line.message);
          return level === "ERROR" || level === "WARN";
        })
      : all;
    const shown = kept.slice(-wanted);
    if (shown.length === 0) return onlyErrors ? `No errors or warnings in the last ${all.length} lines.` : "No log lines.";
    return shown.map((line) => `${line.timestamp.slice(11, 19)} ${cut(line.message)}`).join("\n");
  },
};

const operations: McpTool = {
  name: "operations",
  description: "Recent installs, updates and removals, with the failed step and message when one failed.",
  inputSchema: {
    type: "object",
    properties: { app: { type: "string", description: "Only this app (optional)" }, limit: { type: "integer", default: 5 } },
  },
  detail: (args) => (typeof args.app === "string" ? args.app : null),
  async run(args) {
    const limit = Math.min(20, Math.max(1, Number(args.limit) || 5));
    const appId = typeof args.app === "string" && args.app.trim() ? (await findApp(args.app)).id : null;
    const query = db.select().from(appOperations);
    const rows = await (appId ? query.where(eq(appOperations.appId, appId)) : query)
      .orderBy(desc(appOperations.updatedAt))
      .limit(limit);
    if (rows.length === 0) return "No operations yet.";
    return rows
      .map((row) =>
        [
          when(row.updatedAt.toISOString()),
          `${row.action} ${row.appId}`,
          row.status,
          row.status === "error" ? `at ${row.currentStep}: ${cut(row.errorMessage ?? "no message", 200)}` : null,
        ]
          .filter(Boolean)
          .join(" · "),
      )
      .join("\n");
  },
};

export const MCP_TOOLS: McpTool[] = [overview, appsList, appInfo, appLogs, operations];
