"use client";

import { Search } from "@/components/icons/platform-icons";
import { useEffect, useRef, useState } from "react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { isElevationCancelled } from "@/modules/auth/elevation/elevation-error";
import type { HostServiceActionRequest, HostServicesSnapshot } from "@/lib/shared/contracts/system-services";
import { cn } from "@/lib/utils";
import { CARD } from "@/modules/system/components/monitor/monitor-parts";
import { label, ServiceDetail, serviceName, ServiceState } from "@/modules/system/components/monitor/monitor-service-parts";
import { useHostServiceAction, useHostServiceDetail, useHostServiceLogs, useHostServices } from "@/modules/system/hooks/useHostServices";

const notices: Record<NonNullable<HostServicesSnapshot["reason"]>, string> = {
  demo: "Services aren’t shown in the demo.",
  container: "Homeio runs in a container here, so it can’t see the server’s services.",
  unsupported: "Services need Homeio installed directly on a Linux server that uses systemd.",
  systemd_unavailable: "Homeio couldn’t read the services. Check that systemd is running.",
  incomplete: "Some services couldn’t be read, so this list may be incomplete.",
};

const FILTERS = ["all", "active", "failed", "inactive", "other"] as const;
type Filter = (typeof FILTERS)[number];
const COLUMNS = "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 @2xl/monitor:grid-cols-[minmax(0,2.4fr)_minmax(0,1fr)_minmax(0,1fr)]";

function matches(state: string, filter: Filter) {
  return filter === "all" || (filter === "other" ? !["active", "inactive", "failed"].includes(state) : state === filter);
}

export function MonitorServices() {
  const inventory = useHostServices();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [selected, setSelected] = useState("");
  const [logsUnit, setLogsUnit] = useState("");
  const [confirm, setConfirm] = useState<HostServiceActionRequest | null>(null);
  const [feedback, setFeedback] = useState<{ error: boolean; message: string } | null>(null);
  const mutation = useHostServiceAction();
  // systemd also lists units that others mention but that aren’t installed.
  const services = (inventory.data?.services ?? []).filter((row) => row.loadState !== "not-found");
  const query = search.trim().toLowerCase();
  const rows = services
    .filter((row) => matches(row.activeState, filter) && (!query || `${row.unit} ${row.description}`.toLowerCase().includes(query)))
    .sort((a, b) => a.unit.localeCompare(b.unit));
  // Nothing picked yet: the first service that failed, else the first one.
  const unit = (rows.find((row) => row.unit === selected) ?? rows.find((row) => row.activeState === "failed") ?? rows[0])?.unit ?? "";
  const detail = useHostServiceDetail(unit);
  // On a phone the details sit under the list: show them once a service is picked.
  const detailBox = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selected) detailBox.current?.scrollIntoView?.({ block: "nearest" });
  }, [selected, detail.data?.unit]);
  const logsOpen = Boolean(unit && logsUnit === unit);
  const logs = useHostServiceLogs(unit, logsOpen);
  const available = Boolean(inventory.data) && inventory.data?.status !== "unavailable";

  async function perform(input: HostServiceActionRequest) {
    setFeedback(null);
    try {
      await mutation.mutateAsync(input);
      const done = { start: "started", stop: "stopped", restart: "restarted" }[input.action];
      setFeedback({ error: false, message: `${serviceName(input.unit)} ${done}.` });
    } catch (error) {
      if (!isElevationCancelled(error)) setFeedback({ error: true, message: error instanceof Error ? error.message : "That didn’t work." });
    }
  }

  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-3">
        <h1 className="min-w-[min(100%,160px)] flex-1 text-[30px] leading-tight font-extrabold tracking-[-0.02em]">Services</h1>
        <label className={cn(CARD, "flex h-[42px] w-[260px] items-center gap-2 rounded-full px-3.5 text-fg-2")}>
          <Search className="size-4 shrink-0" strokeWidth={2.4} />
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Filter by name"
            aria-label="Filter services"
            className="min-w-0 flex-1 bg-transparent text-sm font-medium text-fg outline-none placeholder:text-fg-3"
          />
        </label>
        <div role="group" aria-label="Show" className={cn(CARD, "flex max-w-full gap-0.5 overflow-x-auto rounded-[20px] p-1")}>
          {FILTERS.map((id) => {
            const count = services.filter((row) => matches(row.activeState, id)).length;
            if (id === "other" && !count) return null;
            return (
              <button
                key={id}
                type="button"
                aria-pressed={filter === id}
                onClick={() => setFilter(id)}
                className={cn("h-8 shrink-0 rounded-2xl px-3.5 text-[13px] whitespace-nowrap", filter === id ? "bg-fg font-extrabold text-bg" : "font-bold hover:bg-hover")}
              >
                {label(id)}{available ? ` · ${count}` : ""}
              </button>
            );
          })}
        </div>
      </div>

      {inventory.data?.reason ? <p role="status" className={cn(CARD, "shrink-0 px-[18px] py-4 text-sm font-semibold text-fg-2")}>{notices[inventory.data.reason]}</p> : null}
      {inventory.isError ? <p role="alert" className={cn(CARD, "shrink-0 px-[18px] py-4 text-sm font-semibold text-danger-ink")}>Homeio couldn’t refresh the services.</p> : null}
      {feedback ? <p role={feedback.error ? "alert" : "status"} className={cn(CARD, "shrink-0 px-[18px] py-4 text-sm font-semibold", feedback.error ? "text-danger-ink" : "text-ok-ink")}>{feedback.message}</p> : null}

      {available || inventory.isPending ? (
        <div className="flex flex-col gap-3.5 @4xl/monitor:min-h-0 @4xl/monitor:flex-1 @4xl/monitor:flex-row">
          <article aria-label="Services" className={cn(CARD, "flex max-h-[420px] min-w-0 flex-1 flex-col px-[18px] py-1 @4xl/monitor:max-h-none")}>
            <div className={cn(COLUMNS, "h-[42px] shrink-0 border-b border-line text-[13px] font-bold text-fg-2")}>
              <span>Service</span>
              <span>Status</span>
              <span className="hidden @2xl/monitor:block">At startup</span>
            </div>
            {rows.length === 0 ? (
              <p role="status" className="py-8 text-center text-sm font-semibold text-fg-2">
                {inventory.isPending ? "Reading the services…" : "Nothing matches that filter."}
              </p>
            ) : (
              <div className="-mx-2.5 flex min-h-0 flex-col overflow-y-auto py-1">
                {rows.map((row) => (
                  <button
                    key={row.unit}
                    type="button"
                    aria-label={row.unit}
                    aria-pressed={unit === row.unit}
                    onClick={() => { setSelected(row.unit); setLogsUnit(""); }}
                    className={cn(COLUMNS, "h-[54px] shrink-0 rounded-[14px] px-2.5 text-left text-[15px] transition-colors", unit === row.unit ? "bg-accent-soft" : "hover:bg-hover")}
                  >
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate font-bold">{serviceName(row.unit)}</span>
                      <span className="truncate text-[12.5px] font-semibold text-fg-2">{row.description}</span>
                    </span>
                    <span><ServiceState value={row.activeState} /></span>
                    <span className="hidden truncate font-semibold text-fg-2 @2xl/monitor:block">{label(row.startup)}</span>
                  </button>
                ))}
              </div>
            )}
          </article>
          {unit ? (
            <div ref={detailBox} className="flex shrink-0">
              <ServiceDetail
                key={unit}
                service={detail.data}
                error={detail.isError}
                disabled={mutation.isPending || detail.isError || inventory.isError}
                onAction={(action) => setConfirm({ unit, action, confirmed: true })}
                logsOpen={logsOpen}
                onLogs={() => setLogsUnit(logsOpen ? "" : unit)}
                logs={logs.data}
                logsError={logs.isError}
              />
            </div>
          ) : null}
        </div>
      ) : null}

      <AlertDialog open={Boolean(confirm)} onOpenChange={(open) => { if (!open) setConfirm(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm ? `${label(confirm.action)} ${serviceName(confirm.unit)}?` : ""}</AlertDialogTitle>
            <AlertDialogDescription>Other services that depend on it may stop working while it’s down.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (confirm) { const input = confirm; setConfirm(null); void perform(input); } }}>{confirm ? label(confirm.action) : ""}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
