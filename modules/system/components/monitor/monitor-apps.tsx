"use client";

import { Search } from "@/components/icons/platform-icons";
import { cn } from "@/lib/utils";
import { appAddressLabel, type AppActionTarget } from "@/modules/apps/components/app-grid-presenters";
import type { AppWindowTab } from "@/modules/apps/components/app-window/app-window-model";
import { useSharedStoreActions } from "@/modules/apps/hooks/StoreActionsContext";
import { formatMemory, formatRate, upFor, type MonitorRow } from "@/modules/system/components/monitor/monitor-model";
import { CARD, RowLogo, RowStatus } from "@/modules/system/components/monitor/monitor-parts";
import { AppAvailabilitySummary } from "@/modules/system/components/monitor/app-availability";
import { MonitorProcesses } from "@/modules/system/components/monitor/monitor-processes";
import { useHostProcesses } from "@/modules/system/hooks/useHostProcesses";
import { useState } from "react";

const COLUMNS = "grid-cols-[2fr_1.1fr_0.8fr_0.9fr_1fr_0.9fr]";

/** What went wrong, in a sentence, for the apps that need attention. */
function attentionNote(row: MonitorRow) {
  const condition = row.app?.condition;
  if (!row.status.attention) return null;
  if (condition?.condition === "crashed" || row.status.label.startsWith("Crashed")) {
    return condition?.exitCode != null ? `Exited with code ${condition.exitCode}. Restart it, or read its logs to see why.` : "It stopped on its own. Read its logs to see why.";
  }
  if (condition?.condition === "restarting") return "It keeps restarting. Its logs usually say why.";
  if (condition?.condition === "unhealthy") return "It runs but fails its health check.";
  if (condition?.condition === "partial") return "Some of its containers aren’t running.";
  return null;
}

function Details({
  row,
  onOpenApp,
  onOpenTerminal,
}: {
  row: MonitorRow;
  onOpenApp?: (target: AppActionTarget, tab: AppWindowTab) => void;
  onOpenTerminal?: (containerName: string) => void;
}) {
  const { restartApp, stopApp, startApp } = useSharedStoreActions();
  const [error, setError] = useState<string | null>(null);
  const app = row.app;
  const target: AppActionTarget | null = app
    ? { appId: app.id, appName: row.name, dashboardUrl: "", containerName: row.containerName ?? "" }
    : null;
  const note = attentionNote(row);
  const facts = [
    { k: "Image", v: row.summary?.installedImage ?? row.summary?.image ?? null },
    { k: "Web address", v: (app ? appAddressLabel(app) : null) ?? (row.ports[0] && typeof window !== "undefined" ? `${window.location.hostname}:${row.ports[0]}` : null) },
    { k: "Containers", v: row.kind === "app" ? String(row.containerCount) : null },
    { k: "Up for", v: upFor(row.statusLine) },
  ].filter((fact): fact is { k: string; v: string } => Boolean(fact.v));
  const run = (action: () => Promise<unknown>) => {
    setError(null);
    action().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "That didn’t work."));
  };
  const button = "h-11 rounded-full bg-surface-2 text-sm font-bold hover:bg-surface-3 disabled:opacity-50";

  return (
    <aside aria-label={row.name} className={cn(CARD, "flex w-full shrink-0 flex-col gap-3.5 p-5 @4xl/monitor:w-[330px]")}>
      <div className="flex items-center gap-3">
        <RowLogo row={row} size={48} />
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-[19px] font-extrabold">{row.name}</span>
          <span className={cn("truncate text-[13px] font-bold", row.status.attention ? "text-warn-ink" : "text-fg-2")}>
            {row.statusLine ?? row.status.label}
          </span>
        </span>
      </div>
      {note ? <div className="rounded-2xl bg-warn-soft px-3.5 py-3 text-sm font-semibold text-warn-ink">{note}</div> : null}
      {facts.map((fact) => (
        <div key={fact.k} className="flex justify-between gap-3 border-t border-line pt-2.5 text-sm">
          <span className="font-semibold text-fg-2">{fact.k}</span>
          <span className="min-w-0 truncate text-right font-bold">{fact.v}</span>
        </div>
      ))}
      {row.kind === "app" && app ? <AppAvailabilitySummary appId={app.id} /> : null}
      {error ? <p role="alert" className="text-[13px] font-semibold text-danger-ink">{error}</p> : null}
      <span className="flex-1" />
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          disabled={!target}
          onClick={() => target && onOpenApp?.(target, "logs")}
          className="h-11 rounded-full bg-accent-fill text-sm font-extrabold text-white hover:brightness-110 disabled:opacity-50"
        >
          View logs
        </button>
        <button type="button" disabled={!app} onClick={() => app && run(() => restartApp(app.id))} className={button}>
          Restart
        </button>
        <button
          type="button"
          disabled={!row.containerName}
          onClick={() => row.containerName && onOpenTerminal?.(row.containerName)}
          className={button}
        >
          Terminal
        </button>
        {row.status.running ? (
          <button type="button" disabled={!app} onClick={() => app && run(() => stopApp(app.id))} className={cn(button, "text-danger-ink")}>
            Stop
          </button>
        ) : (
          <button type="button" disabled={!app} onClick={() => app && run(() => startApp(app.id))} className={cn(button, "text-ok-ink")}>
            Start
          </button>
        )}
      </div>
    </aside>
  );
}

export function MonitorApps({
  rows,
  daemonDown,
  onOpenApp,
  onOpenTerminal,
}: {
  rows: { apps: MonitorRow[]; containers: MonitorRow[] };
  daemonDown: boolean;
  onOpenApp?: (target: AppActionTarget, tab: AppWindowTab) => void;
  onOpenTerminal?: (containerName: string) => void;
}) {
  const [show, setShow] = useState<"apps" | "containers" | "system">("apps");
  const processes = useHostProcesses(show === "system");
  const [query, setQuery] = useState("");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);

  const list = show === "apps" ? rows.apps : show === "containers" ? rows.containers : [];
  const needle = query.trim().toLowerCase();
  const filtered = needle
    ? list.filter((row) => row.name.toLowerCase().includes(needle) || row.ports.some((port) => String(port).includes(needle)))
    : list;
  // Nothing picked yet: the first app that needs attention, else the busiest.
  const selected =
    filtered.find((row) => row.key === selectedKey) ?? filtered.find((row) => row.status.attention) ?? filtered[0] ?? null;

  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-3">
        <h1 className="min-w-[min(100%,240px)] flex-1 text-[30px] leading-tight font-extrabold tracking-[-0.02em]">Apps and processes</h1>
        <label className={cn(CARD, "flex h-[42px] w-[260px] items-center gap-2 rounded-full px-3.5 text-fg-2")}>
          <Search className="size-4 shrink-0" strokeWidth={2.4} />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filter by name or port"
            aria-label="Filter"
            className="min-w-0 flex-1 bg-transparent text-sm font-medium text-fg outline-none placeholder:text-fg-3"
          />
        </label>
        <div role="group" aria-label="Show" className={cn(CARD, "flex gap-0.5 rounded-[20px] p-1")}>
          {(
            [
              ["apps", `Apps · ${rows.apps.length}`],
              ["containers", `Containers · ${rows.containers.length}`],
              ["system", processes.data ? `System · ${processes.data.total}` : "System"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={show === id}
              onClick={() => setShow(id)}
              className={cn("h-8 rounded-2xl px-3.5 text-[13px]", show === id ? "bg-fg font-extrabold text-bg" : "font-bold hover:bg-hover")}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {show === "system" ? (
        <MonitorProcesses query={query} data={processes.data} error={processes.isError} />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-3.5 @4xl/monitor:flex-row">
          <article aria-label={show === "apps" ? "Apps" : "Containers"} className={cn(CARD, "flex min-w-0 flex-1 flex-col px-[18px] py-1")}>
            <div className={cn("grid h-[42px] shrink-0 items-center border-b border-line text-[13px] font-bold text-fg-2", COLUMNS)}>
              <span>{show === "apps" ? "App" : "Container"}</span>
              <span>Status</span>
              <span>CPU</span>
              <span>Memory</span>
              <span>Network</span>
              <span>Port</span>
            </div>
            {filtered.length === 0 ? (
              <p className="py-8 text-center text-sm font-semibold text-fg-2">
                {daemonDown ? "Docker isn’t answering." : needle ? "Nothing matches that filter." : show === "apps" ? "No apps installed yet." : "No containers."}
              </p>
            ) : (
              <div className="-mx-2.5 flex min-h-0 flex-col overflow-y-auto py-1">
                {filtered.map((row) => (
                  <button
                    key={row.key}
                    type="button"
                    aria-pressed={selected?.key === row.key}
                    onClick={() => setSelectedKey(row.key)}
                    className={cn(
                      "grid h-[54px] shrink-0 items-center rounded-[14px] px-2.5 text-left text-[15px] transition-colors",
                      COLUMNS,
                      selected?.key === row.key ? "bg-accent-soft" : "hover:bg-hover",
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-3 font-bold">
                      <RowLogo row={row} />
                      <span className="truncate">{row.name}</span>
                    </span>
                    <span>
                      <RowStatus row={row} />
                    </span>
                    <span className="font-semibold tabular-nums">{row.containerCount ? `${row.cpu.toFixed(1)}%` : "—"}</span>
                    <span className="font-semibold tabular-nums">{row.containerCount ? formatMemory(row.memoryUsed) : "—"}</span>
                    <span className="font-semibold text-fg-2 tabular-nums">{row.containerCount ? formatRate(row.networkRate) : "—"}</span>
                    <span className="truncate font-semibold text-fg-2 tabular-nums">{row.ports.length ? row.ports.join(", ") : "—"}</span>
                  </button>
                ))}
              </div>
            )}
          </article>
          {selected ? <Details key={selected.key} row={selected} onOpenApp={onOpenApp} onOpenTerminal={onOpenTerminal} /> : null}
        </div>
      )}
    </>
  );
}
