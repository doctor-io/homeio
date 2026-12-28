"use client";

import { useEffect, useRef } from "react";
import { StatusChip } from "@/components/ui/status-chip";
import type { HostServiceDetail, HostServiceLogs, ServiceAction } from "@/lib/shared/contracts/system-services";
import { cn } from "@/lib/utils";
import { CARD } from "@/modules/system/components/monitor/monitor-parts";

export const label = (value: string | null) => value ? value[0]!.toUpperCase() + value.slice(1).replaceAll("-", " ") : "Unknown";
export const serviceName = (unit: string) => unit.replace(/\.service$/, "");

export function ServiceState({ value }: { value: string }) {
  return (
    <StatusChip tone={value === "active" ? "ok" : value === "failed" ? "danger" : value === "inactive" ? "neutral" : "warn"} pulse={value === "active"} className="h-7 px-3">
      {label(value)}
    </StatusChip>
  );
}

function LogLines({ logs, error }: { logs?: HostServiceLogs; error: boolean }) {
  const text = error || logs?.status === "unavailable"
    ? "Homeio couldn’t read these logs."
    : !logs
      ? "Reading the logs…"
      : logs.entries.length === 0
        ? "Nothing in the logs."
        : logs.entries.map((entry) => `${entry.timestamp ? new Date(entry.timestamp).toLocaleTimeString() : "—"}  ${entry.message}`).join("\n");
  const box = useRef<HTMLPreElement>(null);
  // The newest lines are at the end.
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [text]);
  return (
    <pre ref={box} role={error ? "alert" : undefined} aria-label="Logs" tabIndex={0} className="min-h-32 max-h-80 flex-1 overflow-y-auto rounded-[14px] bg-[#1B1C22] px-3.5 py-3 font-mono text-xs leading-[1.7] break-words whitespace-pre-wrap text-[#D8DBE0] @4xl/monitor:max-h-none">
      {text}
    </pre>
  );
}

export function ServiceDetail({ service, error, disabled, onAction, onLogs, logsOpen, logs, logsError }: {
  service?: HostServiceDetail;
  error: boolean;
  disabled: boolean;
  onAction: (action: ServiceAction) => void;
  onLogs: () => void;
  logsOpen: boolean;
  logs?: HostServiceLogs;
  logsError: boolean;
}) {
  const facts = service ? [
    ["Status", `${label(service.activeState)}, ${service.subState}`],
    ["At startup", label(service.startup)],
    ["Active since", service.activeSince ? new Date(service.activeSince).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : null],
    ["Main process", service.mainPid?.toString() ?? null],
  ].filter((fact): fact is [string, string] => Boolean(fact[1])) : [];
  return (
    <aside aria-label="Selected service" className={cn(CARD, "flex w-full shrink-0 flex-col gap-3 p-5 @4xl/monitor:w-[360px]")}>
      {service ? (
        <>
          <span className="flex min-w-0 flex-col">
            <h2 className="text-[19px] font-extrabold break-words">{serviceName(service.unit)}</h2>
            <span className="text-[13px] font-bold break-words text-fg-2">{service.description}</span>
          </span>
          {facts.map(([key, value]) => (
            <div key={key} className="flex justify-between gap-3 border-t border-line pt-2.5 text-sm">
              <span className="font-semibold text-fg-2">{key}</span>
              <span className="min-w-0 text-right font-bold">{value}</span>
            </div>
          ))}
          {logsOpen ? <LogLines logs={logs} error={logsError} /> : <span className="flex-1" />}
          {service.management === "read-only" ? <p className="text-[13px] font-semibold text-fg-2">Read-only, so Homeio can’t start or stop it.</p> : null}
          <div className="grid grid-cols-2 gap-2">
            <button type="button" aria-pressed={logsOpen} onClick={onLogs} className="col-span-2 h-11 rounded-full bg-accent-fill text-sm font-extrabold text-white hover:brightness-110">
              {logsOpen ? "Hide logs" : "View logs"}
            </button>
            {service.allowedActions.map((action) => (
              <button
                key={action}
                type="button"
                disabled={disabled}
                onClick={() => onAction(action)}
                className={cn("h-11 rounded-full bg-surface-2 text-sm font-bold hover:bg-surface-3 disabled:opacity-50", action === "stop" && "text-danger-ink", action === "start" && "text-ok-ink")}
              >
                {label(action)}
              </button>
            ))}
          </div>
        </>
      ) : (
        <p role={error ? "alert" : "status"} className="text-sm font-semibold text-fg-2">{error ? "Homeio couldn’t read this service." : "Reading this service…"}</p>
      )}
    </aside>
  );
}
