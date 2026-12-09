"use client";

import { formatBytesCompact } from "@/lib/client/format";
import {
  defaultSortDirection,
  filterProcesses,
  formatCpuPercent,
  processStateLabel,
  sortProcesses,
  type ProcessSortKey,
  type SortDirection,
} from "@/lib/client/process-list";
import type { ProcessInfo, ProcessListResponse } from "@/lib/shared/contracts/processes";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ChevronRight,
  Cpu,
  List,
  MemoryStick,
  Gauge,
  Search,
} from "@/components/icons/platform-icons";
import { PANEL_INSET } from "@/lib/ui/surface-tokens";
import { cn } from "@/lib/utils";
import { useId, useMemo, useState } from "react";

/** Rows drawn before "Show all"; a server has a few hundred processes, most of them idle. */
const DESKTOP_ROW_LIMIT = 200;
const MOBILE_ROW_LIMIT = 60;
const MOBILE_TOP_COUNT = 5;

export type ProcessListState = {
  data: ProcessListResponse | undefined;
  isLoading: boolean;
  error: unknown;
};

export type ProcessContainerLookup = {
  /** Container id → container name. */
  names: Map<string, string>;
  /** Container id → the installed app's logo, when the container belongs to one. */
  logos: Map<string, string | null>;
};

function errorText(error: unknown) {
  return error instanceof Error ? error.message : "Could not load processes";
}

/** The app's icon when the process runs in an app's container, else its initial. */
function ProcessAvatar({ name, logoUrl, className }: { name: string; logoUrl: string | null; className?: string }) {
  const [failed, setFailed] = useState(false);
  if (logoUrl && !failed) {
    return (
      <span className={cn("flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-glass-border bg-white/90", className)}>
        {/* eslint-disable-next-line @next/next/no-img-element -- store logos are remote and unsized */}
        <img src={logoUrl} alt="" className="size-full object-contain p-0.5" onError={() => setFailed(true)} />
      </span>
    );
  }
  return (
    <span aria-hidden="true" className={cn("flex size-7 shrink-0 items-center justify-center rounded-lg border border-glass-border bg-background/55 font-mono text-xs font-bold text-primary", className)}>
      {name.replace(/^[^a-z0-9]+/i, "")[0]?.toUpperCase() ?? "?"}
    </span>
  );
}

function UsageBar({ percent, className, barClassName }: { percent: number; className?: string; barClassName?: string }) {
  return (
    <span aria-hidden="true" className={cn("block h-1 overflow-hidden rounded-full bg-foreground/10", className)}>
      <span
        className={cn("block h-full rounded-full transition-[width] duration-500", barClassName)}
        style={{ width: `${Math.min(100, Math.max(percent > 0 ? 2 : 0, percent))}%` }}
      />
    </span>
  );
}

function useSortedProcesses(
  data: ProcessListResponse | undefined,
  filter: { query: string; showKernelThreads: boolean; containerNames: Map<string, string> },
  sortKey: ProcessSortKey,
  direction: SortDirection,
) {
  return useMemo(() => {
    const processes = data?.processes ?? [];
    return sortProcesses(filterProcesses(processes, filter), sortKey, direction);
  }, [data, filter, sortKey, direction]);
}

// ── Desktop ───────────────────────────────────────────────────────────────────

function StatTile({
  label,
  icon: Icon,
  value,
  sub,
  color,
}: {
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  value: string;
  sub: string;
  color: string;
}) {
  return (
    <div className={cn(PANEL_INSET, "flex min-w-0 flex-col gap-2 px-4 py-3")}>
      <div className="flex items-center justify-between">
        <span className="text-[10px] font-semibold uppercase tracking-[0.16em] text-muted-foreground/50">{label}</span>
        <div className={cn("flex size-6 items-center justify-center rounded-md border border-glass-border/60 bg-background/55", color)}>
          <Icon className="size-3" />
        </div>
      </div>
      <div className="truncate font-mono text-2xl font-bold tabular-nums text-foreground" title={value}>
        {value}
      </div>
      <div className="truncate text-[11px] text-muted-foreground/70" title={sub}>{sub}</div>
    </div>
  );
}

const COLUMNS: { key: ProcessSortKey | null; label: string; className: string }[] = [
  { key: "name", label: "Process", className: "w-auto text-left" },
  { key: "pid", label: "PID", className: "w-20 text-right" },
  { key: "user", label: "User", className: "w-28 text-left" },
  { key: "cpu", label: "CPU", className: "w-32 text-right" },
  { key: "memory", label: "Memory", className: "w-36 text-right" },
  { key: "threads", label: "Threads", className: "w-20 text-right" },
  { key: "state", label: "State", className: "w-28 text-left" },
];

export function DesktopProcessesPanel({
  state,
  query,
  containers,
}: {
  state: ProcessListState;
  query: string;
  containers: ProcessContainerLookup;
}) {
  const { data, isLoading, error } = state;
  const [sortKey, setSortKey] = useState<ProcessSortKey>("cpu");
  const [direction, setDirection] = useState<SortDirection>("desc");
  const [showKernelThreads, setShowKernelThreads] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const filter = useMemo(
    () => ({ query, showKernelThreads, containerNames: containers.names }),
    [query, showKernelThreads, containers.names],
  );
  const rows = useSortedProcesses(data, filter, sortKey, direction);
  const visibleRows = showAll ? rows : rows.slice(0, DESKTOP_ROW_LIMIT);
  const top = useMemo(
    () => sortProcesses((data?.processes ?? []).filter((p) => !p.kernelThread), "cpu", "desc")[0] ?? null,
    [data],
  );

  function sortBy(key: ProcessSortKey) {
    if (key === sortKey) {
      setDirection((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setDirection(defaultSortDirection(key));
    }
  }

  const totals = data?.totals;
  const memoryShare = data && data.memoryTotalBytes > 0 && totals ? (totals.memoryBytes / data.memoryTotalBytes) * 100 : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 p-3">
      <div className="grid shrink-0 grid-cols-2 gap-2 md:grid-cols-4">
        <StatTile
          label="Processes"
          icon={List}
          value={totals ? String(totals.processes) : "--"}
          sub={totals ? `${totals.running} running · ${totals.threads} threads` : "--"}
          color="text-primary"
        />
        <StatTile
          label="CPU"
          icon={Cpu}
          value={totals ? formatCpuPercent(totals.cpuPercent) : "--"}
          sub={data ? `All processes · ${data.cpuCount} ${data.cpuCount === 1 ? "core" : "cores"}` : "--"}
          color="text-primary"
        />
        <StatTile
          label="Memory"
          icon={MemoryStick}
          value={totals ? formatBytesCompact(totals.memoryBytes, 1) : "--"}
          sub={memoryShare !== null && data ? `${memoryShare.toFixed(1)}% of ${formatBytesCompact(data.memoryTotalBytes, 1)} (RSS)` : "--"}
          color="text-chart-2"
        />
        <StatTile
          label="Top CPU"
          icon={Gauge}
          value={top ? top.name : "--"}
          sub={top ? `${formatCpuPercent(top.cpuPercent)} CPU · PID ${top.pid}` : "--"}
          color="text-sky-400"
        />
      </div>

      {data?.inContainer ? (
        <p className={cn(PANEL_INSET, "shrink-0 px-4 py-2.5 text-xs text-muted-foreground")}>
          Homeio runs in Docker, so this lists the processes of its own container. Run it with{" "}
          <code className="font-mono text-foreground/80">pid: host</code> to see every process on the host.
        </p>
      ) : null}

      <div className={cn(PANEL_INSET, "flex min-h-0 flex-1 flex-col overflow-hidden")}>
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-glass-border/50 px-4 py-2.5">
          <div className="flex items-center gap-2">
            <Cpu className="size-3.5 text-primary" />
            <span className="text-xs font-semibold text-foreground">Processes</span>
            {data?.available ? (
              <span className="flex items-center gap-1 text-[11px] text-status-green">
                <span className="size-1.5 rounded-full bg-status-green" />
                Live
              </span>
            ) : null}
          </div>
          <label className="flex cursor-pointer items-center gap-2 text-[11px] text-muted-foreground hover:text-foreground">
            <input
              type="checkbox"
              checked={showKernelThreads}
              onChange={(e) => setShowKernelThreads(e.target.checked)}
              className="size-3.5 accent-[var(--primary)]"
            />
            Show kernel threads
          </label>
        </div>

        {isLoading ? (
          <p className="px-4 py-8 text-center text-sm text-muted-foreground">Reading processes…</p>
        ) : error ? (
          <p className="flex items-center justify-center gap-2 px-4 py-8 text-sm text-status-amber">
            <AlertTriangle className="size-4" />
            {errorText(error)}
          </p>
        ) : data && !data.available ? (
          <p className="px-4 py-8 text-center text-sm text-muted-foreground">{data.unavailableReason}</p>
        ) : (
          <div className="min-h-0 flex-1 overflow-auto">
            <table className="w-full min-w-[760px] table-fixed border-collapse text-xs">
              <caption className="sr-only">Processes, sorted by {sortKey} {direction === "asc" ? "ascending" : "descending"}</caption>
              <thead className="sticky top-0 z-10 bg-card/95 backdrop-blur">
                <tr className="border-b border-glass-border/40 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground/60">
                  {COLUMNS.map((column) => {
                    const active = column.key !== null && column.key === sortKey;
                    return (
                      <th
                        key={column.label}
                        scope="col"
                        aria-sort={active ? (direction === "asc" ? "ascending" : "descending") : undefined}
                        className={cn("px-3 py-2 font-semibold first:pl-4 last:pr-4", column.className)}
                      >
                        {column.key ? (
                          <button
                            type="button"
                            onClick={() => sortBy(column.key as ProcessSortKey)}
                            className={cn(
                              "inline-flex items-center gap-1 uppercase tracking-[0.14em] transition-colors hover:text-foreground",
                              active && "text-primary",
                            )}
                          >
                            {column.label}
                            {active ? (direction === "asc" ? <ArrowUp className="size-3" aria-hidden="true" /> : <ArrowDown className="size-3" aria-hidden="true" />) : null}
                          </button>
                        ) : (
                          column.label
                        )}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody className="divide-y divide-glass-border/30">
                {visibleRows.length === 0 ? (
                  <tr>
                    <td colSpan={COLUMNS.length} className="px-4 py-8 text-center text-sm text-muted-foreground">
                      {query ? "No processes match your search" : "No processes"}
                    </td>
                  </tr>
                ) : (
                  visibleRows.map((p) => {
                    const containerName = p.containerId ? containers.names.get(p.containerId) : undefined;
                    return (
                      <tr key={p.pid} className="transition-colors hover:bg-background/30">
                        <td className="py-1.5 pl-4 pr-3">
                          <div className="flex min-w-0 items-center gap-2.5">
                            <ProcessAvatar name={p.name} logoUrl={p.containerId ? (containers.logos.get(p.containerId) ?? null) : null} />
                            <div className="min-w-0">
                              <p className="flex min-w-0 items-center gap-1.5">
                                <span className="truncate text-[13px] font-medium text-foreground">{p.name}</span>
                                {containerName ? (
                                  <span className="shrink-0 truncate rounded bg-primary/12 px-1.5 py-px text-[10px] font-medium text-primary" title={`Container ${containerName}`}>
                                    {containerName}
                                  </span>
                                ) : null}
                              </p>
                              <p className="truncate font-mono text-[11px] text-muted-foreground/60" title={p.command || undefined}>
                                {p.command || (p.kernelThread ? "kernel thread" : "—")}
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className="px-3 text-right font-mono tabular-nums text-muted-foreground">{p.pid}</td>
                        <td className="truncate px-3 text-muted-foreground" title={p.user}>{p.user}</td>
                        <td className="px-3 text-right">
                          <span className="font-mono tabular-nums text-foreground">{formatCpuPercent(p.cpuPercent)}</span>
                          <UsageBar percent={p.cpuPercent} className="ml-auto mt-1 w-16" barClassName="bg-primary" />
                        </td>
                        <td className="px-3 text-right">
                          <span className="font-mono tabular-nums text-foreground">{formatBytesCompact(p.memoryBytes, 1)}</span>
                          <UsageBar percent={p.memoryPercent} className="ml-auto mt-1 w-16" barClassName="bg-chart-2" />
                        </td>
                        <td className="px-3 text-right font-mono tabular-nums text-muted-foreground">{p.threads}</td>
                        <td className="truncate px-3 pr-4 text-muted-foreground">{processStateLabel(p.state)}</td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
            {rows.length > visibleRows.length ? (
              <div className="border-t border-glass-border/40 px-4 py-2.5 text-center">
                <button type="button" onClick={() => setShowAll(true)} className="text-xs font-medium text-primary hover:underline">
                  Show all {rows.length} processes
                </button>
              </div>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}

// ── Phone and tablet ──────────────────────────────────────────────────────────

type MobileSortKey = "cpu" | "memory" | "name";
const MOBILE_SORTS: { key: MobileSortKey; label: string }[] = [
  { key: "cpu", label: "CPU" },
  { key: "memory", label: "Memory" },
  { key: "name", label: "Name" },
];

function SegmentedControl<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { key: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  // A radio group: one tab stop, and the arrow keys move focus and selection together.
  function onKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, index: number) {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    const target = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 : step ? (index + step + options.length) % options.length : -1;
    if (target < 0) return;
    event.preventDefault();
    const option = options[target];
    if (!option) return;
    onChange(option.key);
    const buttons = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]');
    buttons?.[target]?.focus();
  }

  return (
    <div role="radiogroup" aria-label={label} className="grid auto-cols-fr grid-flow-col gap-0.5 rounded-[0.7rem] bg-foreground/[0.07] p-0.5">
      {options.map((option, index) => (
        <button
          key={option.key}
          type="button"
          role="radio"
          aria-checked={value === option.key}
          tabIndex={value === option.key ? 0 : -1}
          onClick={() => onChange(option.key)}
          onKeyDown={(event) => onKeyDown(event, index)}
          className={cn(
            "min-h-9 cursor-pointer rounded-[0.55rem] px-3 text-[13px] font-medium transition-[background-color,box-shadow,color] focus-visible:outline-2 focus-visible:outline-primary",
            value === option.key
              ? "bg-[var(--mobile-panel)] text-foreground shadow-[0_1px_3px_rgb(0_0_0/0.14)] dark:bg-foreground/[0.18]"
              : "text-muted-foreground active:bg-foreground/5",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function mobileValue(p: ProcessInfo, key: MobileSortKey) {
  return key === "memory" ? formatBytesCompact(p.memoryBytes, 1) : formatCpuPercent(p.cpuPercent);
}

function MobileProcessRow({
  process: p,
  sortKey,
  containers,
  expanded,
  onToggle,
}: {
  process: ProcessInfo;
  sortKey: MobileSortKey;
  containers: ProcessContainerLookup;
  expanded?: boolean;
  onToggle?: () => void;
}) {
  const detailsId = useId();
  const containerName = p.containerId ? containers.names.get(p.containerId) : undefined;
  const barPercent = sortKey === "memory" ? p.memoryPercent : p.cpuPercent;
  const content = (
    <>
      <ProcessAvatar name={p.name} logoUrl={p.containerId ? (containers.logos.get(p.containerId) ?? null) : null} className="size-8 rounded-[0.6rem]" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] font-medium text-foreground">{p.name}</span>
        <span className="block truncate text-xs text-muted-foreground">
          {[containerName, p.user, `PID ${p.pid}`].filter(Boolean).join(" · ")}
        </span>
      </span>
      <span className="w-[4.75rem] shrink-0 text-right @xl/mobile-processes:w-36">
        <span className="block font-mono text-sm font-semibold tabular-nums text-foreground">{mobileValue(p, sortKey)}</span>
        <UsageBar
          percent={barPercent}
          className="ml-auto mt-1 w-full"
          barClassName={sortKey === "memory" ? "bg-chart-2" : "bg-[var(--mobile-accent-text)]"}
        />
      </span>
    </>
  );

  if (!onToggle) {
    return <li className="flex min-h-14 items-center gap-3 px-3.5 py-2">{content}</li>;
  }

  return (
    <li>
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={detailsId}
        onClick={onToggle}
        className="flex min-h-14 w-full cursor-pointer items-center gap-3 px-3.5 py-2 text-left transition-colors active:bg-foreground/10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
      >
        {content}
      </button>
      {expanded ? (
        <dl id={detailsId} className="grid grid-cols-2 gap-x-4 gap-y-2.5 border-t border-[var(--mobile-divider)] bg-foreground/[0.025] px-3.5 py-3 text-xs">
          <div className="col-span-2">
            <dt className="text-muted-foreground">Command</dt>
            <dd className="mt-0.5 break-all font-mono text-[11px] text-foreground">{p.command || (p.kernelThread ? "Kernel thread" : "—")}</dd>
          </div>
          {[
            ["CPU", formatCpuPercent(p.cpuPercent)],
            ["Memory", `${formatBytesCompact(p.memoryBytes, 1)} · ${p.memoryPercent.toFixed(1)}%`],
            ["Threads", String(p.threads)],
            ["State", processStateLabel(p.state)],
            ["User", p.user],
            ["Parent PID", String(p.ppid)],
            ...(containerName ? [["Container", containerName]] : []),
          ].map(([label, value]) => (
            <div key={label} className="min-w-0">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="mt-0.5 truncate font-medium tabular-nums text-foreground">{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </li>
  );
}

function MobileState({ state }: { state: ProcessListState }) {
  const { data, isLoading, error } = state;
  if (isLoading) return <p className="px-4 py-5 text-sm text-muted-foreground">Reading processes…</p>;
  if (error) return <p className="px-4 py-5 text-sm text-status-amber">{errorText(error)}</p>;
  if (data && !data.available) return <p className="px-4 py-5 text-sm text-muted-foreground">{data.unavailableReason}</p>;
  return null;
}

/** The busiest few on the Monitor's first screen, with a row into the full list. */
export function MobileTopProcesses({
  state,
  containers,
  onOpenAll,
}: {
  state: ProcessListState;
  containers: ProcessContainerLookup;
  onOpenAll: () => void;
}) {
  const [sortKey, setSortKey] = useState<"cpu" | "memory">("cpu");
  const filter = useMemo(() => ({ query: "", showKernelThreads: false, containerNames: containers.names }), [containers.names]);
  const top = useSortedProcesses(state.data, filter, sortKey, "desc").slice(0, MOBILE_TOP_COUNT);
  const ready = state.data?.available && !state.isLoading && !state.error;

  return (
    <section aria-labelledby="mobile-top-processes" className="mt-3">
      <div className="mb-2 flex items-center justify-between gap-3 px-1">
        <h3 id="mobile-top-processes" className="text-sm font-semibold">Top processes</h3>
        <div className="w-44">
          <SegmentedControl
            label="Rank processes by"
            options={[{ key: "cpu", label: "CPU" }, { key: "memory", label: "Memory" }]}
            value={sortKey}
            onChange={setSortKey}
          />
        </div>
      </div>
      <div className="mobile-list-group">
        <MobileState state={state} />
        {ready ? (
          <ul className="divide-y divide-[var(--mobile-divider)]">
            {top.map((p) => (
              <MobileProcessRow key={p.pid} process={p} sortKey={sortKey} containers={containers} />
            ))}
          </ul>
        ) : null}
        <button
          type="button"
          onClick={onOpenAll}
          className="flex min-h-12 w-full cursor-pointer items-center gap-3 border-t border-[var(--mobile-divider)] px-3.5 text-left text-[15px] text-[var(--mobile-accent-text)] active:bg-foreground/10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
        >
          <span className="flex-1 font-medium">All processes</span>
          {state.data?.available ? (
            <span className="text-sm tabular-nums text-muted-foreground">{state.data.totals.processes}</span>
          ) : null}
          <ChevronRight className="size-4 text-muted-foreground" aria-hidden="true" />
        </button>
      </div>
    </section>
  );
}

/** The full list, opened from the Monitor's first screen with its own title and Back. */
export function MobileProcessesPage({
  state,
  containers,
}: {
  state: ProcessListState;
  containers: ProcessContainerLookup;
}) {
  const { data } = state;
  const [query, setQuery] = useState("");
  const [sortKey, setSortKey] = useState<MobileSortKey>("cpu");
  const [showKernelThreads, setShowKernelThreads] = useState(false);
  const [limit, setLimit] = useState(MOBILE_ROW_LIMIT);
  const [expandedPid, setExpandedPid] = useState<number | null>(null);
  const filter = useMemo(
    () => ({ query, showKernelThreads, containerNames: containers.names }),
    [query, showKernelThreads, containers.names],
  );
  const rows = useSortedProcesses(data, filter, sortKey, defaultSortDirection(sortKey));
  const kernelThreads = data?.processes.filter((p) => p.kernelThread).length ?? 0;
  const totals = data?.totals;
  const memoryShare = data && totals && data.memoryTotalBytes > 0 ? (totals.memoryBytes / data.memoryTotalBytes) * 100 : null;

  return (
    <section aria-label="Processes" className="@container/mobile-processes min-h-0 flex-1 overflow-y-auto overscroll-contain bg-[var(--mobile-canvas)] px-[var(--mobile-gutter)] pb-6 pt-3 text-foreground [scrollbar-width:none]">
      <dl className="mb-3 grid grid-cols-3 divide-x divide-[var(--mobile-divider)] rounded-2xl border border-[var(--mobile-divider)] bg-[var(--mobile-panel)] py-3 text-center">
        {[
          { label: "Processes", value: totals ? String(totals.processes) : "--", detail: totals ? `${totals.running} running` : null },
          { label: "CPU", value: totals ? formatCpuPercent(totals.cpuPercent) : "--", detail: data ? `${data.cpuCount} ${data.cpuCount === 1 ? "core" : "cores"}` : null },
          { label: "Memory", value: totals ? formatBytesCompact(totals.memoryBytes, 1) : "--", detail: memoryShare !== null ? `${memoryShare.toFixed(0)}% in use` : null },
        ].map((stat) => (
          <div key={stat.label} className="min-w-0 px-2">
            <dt className="text-xs text-muted-foreground">{stat.label}</dt>
            <dd className="mt-1 truncate font-mono text-lg font-semibold tabular-nums">{stat.value}</dd>
            {stat.detail ? <dd className="truncate text-[11px] text-muted-foreground">{stat.detail}</dd> : null}
          </div>
        ))}
      </dl>

      <div className="sticky top-0 z-10 -mx-[var(--mobile-gutter)] mb-3 flex flex-col gap-2 bg-[var(--mobile-canvas)]/92 px-[var(--mobile-gutter)] pb-2 pt-1 backdrop-blur-xl @xl/mobile-processes:flex-row @xl/mobile-processes:items-center">
        <label className="relative block flex-1">
          <span className="sr-only">Search processes</span>
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 opacity-60" aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search name, command, user or app"
            enterKeyHint="search"
            autoCapitalize="none"
            autoCorrect="off"
            className="min-h-10 w-full rounded-[0.7rem] bg-foreground/[0.07] pl-9 pr-3 text-base text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-primary/50"
          />
        </label>
        <div className="@xl/mobile-processes:w-72">
          <SegmentedControl label="Sort processes by" options={MOBILE_SORTS} value={sortKey} onChange={setSortKey} />
        </div>
      </div>

      {data?.inContainer ? (
        <p className="mb-3 px-1 text-xs text-muted-foreground">
          Homeio runs in Docker, so this lists its own container&apos;s processes. Run it with{" "}
          <code className="font-mono">pid: host</code> to see the whole server.
        </p>
      ) : null}

      <div className="mobile-list-group">
        <MobileState state={state} />
        {data?.available && !state.isLoading && !state.error ? (
          rows.length === 0 ? (
            <p className="px-4 py-5 text-sm text-muted-foreground">{query ? "No processes match your search." : "No processes."}</p>
          ) : (
            <ul className="divide-y divide-[var(--mobile-divider)]">
              {rows.slice(0, limit).map((p) => (
                <MobileProcessRow
                  key={p.pid}
                  process={p}
                  sortKey={sortKey}
                  containers={containers}
                  expanded={expandedPid === p.pid}
                  onToggle={() => setExpandedPid((pid) => (pid === p.pid ? null : p.pid))}
                />
              ))}
            </ul>
          )
        ) : null}
      </div>

      <div className="mt-3 flex flex-col gap-2">
        {rows.length > limit ? (
          <button type="button" onClick={() => setLimit((n) => n + MOBILE_ROW_LIMIT)} className="mobile-list-group min-h-11 cursor-pointer px-4 text-[15px] font-medium text-[var(--mobile-accent-text)] active:bg-foreground/10">
            Show {Math.min(MOBILE_ROW_LIMIT, rows.length - limit)} more of {rows.length - limit}
          </button>
        ) : null}
        {kernelThreads > 0 ? (
          <label className="mobile-list-group flex min-h-11 cursor-pointer items-center justify-between gap-3 px-4 text-[15px]">
            <span>Show kernel threads <span className="text-muted-foreground">({kernelThreads})</span></span>
            <input
              type="checkbox"
              role="switch"
              checked={showKernelThreads}
              onChange={(e) => setShowKernelThreads(e.target.checked)}
              className="size-5 accent-[var(--primary)]"
            />
          </label>
        ) : null}
        <p className="px-1 text-[11px] text-muted-foreground">
          CPU is each process&apos;s share of the whole server over the last few seconds. Memory is resident memory (RSS).
        </p>
      </div>
    </section>
  );
}
