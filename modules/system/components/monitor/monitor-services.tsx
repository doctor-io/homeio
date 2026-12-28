"use client";

import { RefreshCw, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { isElevationCancelled } from "@/modules/auth/elevation/elevation-error";
import type { HostServiceActionRequest, HostServicesSnapshot, ServiceAction } from "@/lib/shared/contracts/system-services";
import { cn } from "@/lib/utils";
import { CARD, PageTitle } from "@/modules/system/components/monitor/monitor-parts";
import { label, ServiceDetail, ServiceLogs, ServiceState } from "@/modules/system/components/monitor/monitor-service-parts";
import { useHostServiceAction, useHostServiceDetail, useHostServiceLogs, useHostServices } from "@/modules/system/hooks/useHostServices";

const notices: Record<NonNullable<HostServicesSnapshot["reason"]>, string> = {
  demo: "Host service management is unavailable in demo mode.",
  container: "Host services are unavailable in a container installation.",
  unsupported: "Host services require a native Linux systemd installation.",
  systemd_unavailable: "The system service manager could not be read. Check systemd availability and host permissions.",
  incomplete: "Some services or startup information could not be read. Counts reflect the available records only.",
};

const filters = ["all", "active", "inactive", "failed", "other"] as const;
const columns = "grid grid-cols-[minmax(0,1.7fr)_minmax(78px,0.85fr)_minmax(0,0.8fr)] items-center gap-2";

export function MonitorServices() {
  const inventory = useHostServices();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<(typeof filters)[number]>("all");
  const [selected, setSelected] = useState("");
  const [logsUnit, setLogsUnit] = useState("");
  const [confirm, setConfirm] = useState<HostServiceActionRequest | null>(null);
  const [feedback, setFeedback] = useState<{ error: boolean; message: string } | null>(null);
  const mutation = useHostServiceAction();
  const services = inventory.data?.services;
  const rows = useMemo(() => {
    const query = search.trim().toLowerCase();
    return (services ?? []).filter((row) => {
      const matches = filter === "all" || (filter === "other" ? !["active", "inactive", "failed"].includes(row.activeState) : row.activeState === filter);
      return matches && (!query || `${row.unit} ${row.description}`.toLowerCase().includes(query));
    }).sort((a, b) => a.unit.localeCompare(b.unit));
  }, [services, search, filter]);
  const unit = rows.some((row) => row.unit === selected) ? selected : "";
  const detail = useHostServiceDetail(unit);
  const logsOpen = Boolean(unit && logsUnit === unit && detail.data);
  const logs = useHostServiceLogs(unit, logsOpen);
  const refreshing = inventory.isFetching || detail.isFetching || (logsOpen && logs.isFetching);
  const available = inventory.data?.status !== "unavailable" && Boolean(inventory.data);

  function refresh() {
    void inventory.refetch();
    if (unit) void detail.refetch();
    if (logsOpen) void logs.refetch();
  }

  async function perform(input: HostServiceActionRequest) {
    setFeedback(null);
    try {
      await mutation.mutateAsync(input);
      setFeedback({ error: false, message: `${label(input.action)} completed for ${input.unit}. Systemd reported success.` });
    } catch (error) {
      if (!isElevationCancelled(error)) setFeedback({ error: true, message: error instanceof Error ? error.message : "Could not confirm the service action." });
    }
  }

  return (
    <>
      <PageTitle title="System services" subtitle="Inspect and manage local systemd services">
        <button type="button" disabled={refreshing || mutation.isPending} onClick={refresh} className={cn(CARD, "inline-flex h-10 items-center gap-2 px-4 text-sm font-bold hover:bg-hover disabled:opacity-50")}>
          <RefreshCw size={16} aria-hidden className={refreshing ? "animate-spin" : undefined} />{refreshing ? "Refreshing…" : "Refresh"}
        </button>
      </PageTitle>
      <div className="grid shrink-0 grid-cols-2 gap-3 @3xl/monitor:grid-cols-4">
        {(["Listed", "Active", "Inactive", "Failed"] as const).map((item) => {
          const value = item === "Listed" ? services?.length : services?.filter((row) => row.activeState === item.toLowerCase()).length;
          return <article aria-label={item} key={item} className={cn(CARD, "flex flex-col gap-1 p-4")}><span className="text-sm font-bold text-fg-2">{item}</span><span className="text-[28px] font-extrabold tabular-nums">{available ? value ?? "—" : "—"}</span></article>;
        })}
      </div>
      {inventory.isError ? <p role="alert" className={cn(CARD, "shrink-0 p-4 text-sm font-semibold")}>Could not refresh system services. {services ? "Showing the previous list; refresh before acting." : "Try again."}</p> : null}
      {inventory.data?.reason ? <p role="status" className={cn(CARD, "shrink-0 p-4 text-sm font-semibold text-fg-2")}>{notices[inventory.data.reason]}</p> : null}
      {feedback ? <p role={feedback.error ? "alert" : "status"} className={cn(CARD, "shrink-0 p-4 text-sm font-semibold", feedback.error ? "text-danger-ink" : "text-ok-ink")}>{feedback.message}</p> : null}
      <div className="grid shrink-0 grid-cols-1 gap-3 @5xl/monitor:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <section aria-label="Service list" className={cn(CARD, "min-w-0 overflow-hidden")}>
          <div className="flex flex-wrap items-center gap-3 p-4">
            <h2 className="mr-auto text-lg font-extrabold">Services</h2>
            <label className="flex min-w-[min(100%,150px)] flex-1 items-center gap-2 rounded-xl bg-surface-2 px-3 py-2">
              <Search size={16} aria-hidden className="shrink-0 text-fg-2" />
              <input aria-label="Search services" placeholder="Search services…" value={search} onChange={(event) => setSearch(event.target.value)} className="min-w-0 flex-1 bg-transparent text-sm outline-none" />
            </label>
            <select aria-label="Filter services" value={filter} onChange={(event) => setFilter(event.target.value as (typeof filters)[number])} className="rounded-xl bg-surface-2 px-3 py-2 text-sm font-bold">
              {filters.map((item) => <option key={item} value={item}>{item === "all" ? "All states" : label(item)}</option>)}
            </select>
          </div>
          <div className={cn(columns, "border-y border-line bg-surface-2 px-4 py-3 text-xs font-bold text-fg-2")}><span>Unit</span><span>State</span><span>Startup</span></div>
          <ul className="max-h-[440px] overflow-y-auto divide-y divide-line">
            {rows.map((row) => (
              <li key={row.unit}>
                <button type="button" aria-pressed={unit === row.unit} onClick={() => { setSelected(row.unit); setLogsUnit(""); }} className={cn(columns, "w-full px-4 py-3 text-left text-sm font-semibold", unit === row.unit ? "bg-accent-soft text-accent-ink" : "hover:bg-hover")}>
                  <span className="min-w-0 break-all font-bold">{row.unit}</span>
                  <span><ServiceState value={row.activeState} /></span>
                  <span className="min-w-0 break-words text-xs">{label(row.startup)}</span>
                </button>
              </li>
            ))}
          </ul>
          {rows.length ? null : <p role="status" className="p-4 text-sm font-semibold text-fg-2">{inventory.isPending ? "Reading system services…" : available ? "No matching services." : "No service inventory available."}</p>}
          <p className="border-t border-line p-4 text-xs font-semibold text-fg-2">Showing {rows.length} of {services?.length ?? 0} listed services</p>
        </section>
        <div className="flex min-w-0 flex-col gap-3">
          {unit && detail.data ? <ServiceDetail service={detail.data} disabled={refreshing || mutation.isPending || detail.isError || inventory.isError} onAction={(action: ServiceAction) => setConfirm({ unit, action, confirmed: true })} onLogs={() => setLogsUnit(logsOpen ? "" : unit)} logsOpen={logsOpen} /> : (
            <section aria-label="Selected service" className={cn(CARD, "p-5")}>
              <h2 className="text-lg font-extrabold">Service details</h2>
              <p className="mt-2 text-sm font-semibold text-fg-2">{detail.isFetching ? "Reading service details…" : unit ? "Service details are unavailable. Refresh to try again." : "Select a service to inspect its status and logs."}</p>
            </section>
          )}
          {detail.isError && detail.data ? <p role="alert" className={cn(CARD, "p-4 text-sm text-fg-2")}>Could not refresh service details. Actions are disabled.</p> : null}
          {logsOpen ? <ServiceLogs logs={logs.data} loading={logs.isFetching} error={logs.isError} onRefresh={() => void logs.refetch()} /> : null}
        </div>
      </div>
      <p className="shrink-0 text-xs leading-relaxed font-semibold text-fg-2">Services are read-only by default. Host administrators can opt in exact units; common critical services stay protected. Actions may affect dependencies.</p>
      <AlertDialog open={Boolean(confirm)} onOpenChange={(open) => { if (!open) setConfirm(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm ? label(confirm.action) : ""} {confirm?.unit}?</AlertDialogTitle>
            <AlertDialogDescription>This changes a native systemd service and may affect dependent services. You may be asked to confirm your password again.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (confirm) { const input = confirm; setConfirm(null); void perform(input); } }}>Confirm {confirm?.action}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
