"use client";

import { FileText, RefreshCw, Square, Play, ShieldCheck } from "lucide-react";
import { StatusChip } from "@/components/ui/status-chip";
import type { HostServiceDetail, HostServiceLogs, ServiceAction } from "@/lib/shared/contracts/system-services";
import { cn } from "@/lib/utils";
import { CARD } from "@/modules/system/components/monitor/monitor-parts";

export const label = (value: string | null) => value ? value[0]!.toUpperCase() + value.slice(1).replaceAll("-", " ") : "Unknown";
export const actionButton = "inline-flex min-h-9 items-center justify-center gap-2 rounded-xl bg-surface-2 px-3 py-2 text-sm font-bold hover:bg-hover disabled:opacity-50";

export function ServiceState({ value }: { value: string }) {
  return <StatusChip tone={value === "active" ? "ok" : value === "failed" ? "danger" : value === "inactive" ? "neutral" : "warn"} className="h-7 px-2.5 text-xs">{label(value)}</StatusChip>;
}

export function ServiceDetail({ service, disabled, onAction, onLogs, logsOpen }: {
  service: HostServiceDetail;
  disabled: boolean;
  onAction: (action: ServiceAction) => void;
  onLogs: () => void;
  logsOpen: boolean;
}) {
  const actionIcons = { start: Play, restart: RefreshCw, stop: Square };
  return (
    <section aria-label="Selected service" className={cn(CARD, "flex min-w-0 flex-col gap-3 p-5")}>
      <div>
        <h2 className="break-all text-xl font-extrabold">{service.unit}</h2>
        <p className="break-words text-sm font-semibold text-fg-2">{service.description || "No description"}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <ServiceState value={service.activeState} />
        <StatusChip tone={service.startup === "enabled" ? "ok" : "neutral"} className="h-7 px-2.5 text-xs">{label(service.startup)}</StatusChip>
      </div>
      <dl className="divide-y divide-line border-y border-line text-sm">
        {[
          ["Load state", label(service.loadState)], ["Substate", label(service.subState)],
          ["Main PID", service.mainPid?.toString() ?? "—"],
          ["Active since", service.activeSince ? new Date(service.activeSince).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "—"],
        ].map(([key, value]) => (
          <div key={key} className="flex flex-wrap justify-between gap-2 py-2"><dt className="font-semibold text-fg-2">{key}</dt><dd className="font-bold break-words">{value}</dd></div>
        ))}
      </dl>
      <div className="flex flex-wrap gap-2">
        {service.allowedActions.map((action) => {
          const Icon = actionIcons[action];
          return <button key={action} type="button" disabled={disabled} className={actionButton} onClick={() => onAction(action)}><Icon size={16} aria-hidden />{label(action)}</button>;
        })}
        <button type="button" aria-pressed={logsOpen} className={actionButton} onClick={onLogs}><FileText size={16} aria-hidden />{logsOpen ? "Hide logs" : "View logs"}</button>
      </div>
      {service.management === "read-only" ? (
        <p className="flex items-center gap-2 text-xs font-semibold text-fg-2"><ShieldCheck size={16} className="shrink-0" aria-hidden />Read-only. This service is protected or not opted in on the host.</p>
      ) : (
        <p className="text-xs font-semibold text-fg-2">{service.allowedActions.length ? "Actions require confirmation and may affect dependent services." : "No service actions are available in this state."}</p>
      )}
    </section>
  );
}

export function ServiceLogs({ logs, loading, error, onRefresh }: { logs?: HostServiceLogs; loading: boolean; error: boolean; onRefresh: () => void }) {
  return (
    <section aria-label="Recent service logs" className={cn(CARD, "flex min-w-0 flex-col gap-3 p-5")}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-extrabold">Recent service logs</h2>
        <button type="button" className={actionButton} disabled={loading} onClick={onRefresh}><RefreshCw size={14} aria-hidden />Refresh logs</button>
      </div>
      {loading && !logs ? <p role="status" className="text-sm text-fg-2">Reading journal…</p> : null}
      {error || logs?.status === "unavailable" ? <p role="alert" className="text-sm font-semibold text-fg-2">Could not read all service logs. Check journal access and refresh.</p> : null}
      {logs?.status === "partial" ? <p role="status" className="text-xs font-semibold text-warn-ink">Some journal entries may be missing or shortened.</p> : null}
      {logs?.entries.length ? (
        <ul className="max-h-64 overflow-y-auto rounded-xl bg-bg p-3 font-mono text-xs leading-relaxed">
          {logs.entries.map((entry, index) => <li key={index} className="break-words py-1"><span className="text-fg-2">{entry.timestamp ? new Date(entry.timestamp).toLocaleTimeString() : "—"}</span>{"  "}{entry.message}</li>)}
        </ul>
      ) : logs?.status === "available" ? <p className="text-sm font-semibold text-fg-2">No retained journal entries found.</p> : null}
      <p className="text-xs font-semibold text-fg-3">Up to {logs?.limit ?? 50} retained entries. Logs may contain sensitive information.</p>
    </section>
  );
}
