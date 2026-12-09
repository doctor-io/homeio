"use client";

import { ChevronRightRegular, WarningRegular } from "@fluentui/react-icons";
import type { SystemMetricsSnapshot } from "@/lib/shared/contracts/system";
import { useSystemMetrics } from "@/modules/system/hooks/useSystemMetrics";

/** Disk use at which Home warns that storage is running out. */
export const STORAGE_WARNING_PERCENT = 85;
/** Disk use at which the warning turns into an error. */
export const STORAGE_CRITICAL_PERCENT = 95;

type Metric = { id: "cpu" | "memory" | "disk"; label: string; percent: number | null };

function clampPercent(value: number | null | undefined): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  return Math.min(100, Math.max(0, value));
}

export function readSummaryMetrics(snapshot: SystemMetricsSnapshot | undefined): Metric[] {
  return [
    { id: "cpu", label: "CPU", percent: clampPercent(snapshot?.cpu.normalizedPercent) },
    { id: "memory", label: "Memory", percent: clampPercent(snapshot?.memory.usedPercent) },
    { id: "disk", label: "Disk", percent: clampPercent(snapshot?.storage?.usedPercent) },
  ];
}

export type StorageAlert = {
  level: "warning" | "critical";
  title: string;
  detail: string;
};

const GB = 1024 ** 3;

function formatGb(bytes: number) {
  return `${(bytes / GB).toFixed(1)} GB`;
}

export function readStorageAlert(snapshot: SystemMetricsSnapshot | undefined): StorageAlert | null {
  const storage = snapshot?.storage;
  if (!storage || !Number.isFinite(storage.usedPercent)) return null;
  if (storage.usedPercent < STORAGE_WARNING_PERCENT) return null;
  const critical = storage.usedPercent >= STORAGE_CRITICAL_PERCENT;
  return {
    level: critical ? "critical" : "warning",
    title: critical ? "Storage is full" : "Storage almost full",
    detail: `${formatGb(storage.availableBytes)} left of ${formatGb(storage.totalBytes)} on ${storage.mountPath}`,
  };
}

function formatPercent(value: number | null) {
  if (value === null) return "–";
  return `${value < 10 ? value.toFixed(1) : Math.round(value)}%`;
}

function barTone(metric: Metric) {
  if (metric.percent === null) return "bg-[var(--mobile-divider)]";
  if (metric.percent >= STORAGE_CRITICAL_PERCENT) return "bg-status-red";
  if (metric.percent >= STORAGE_WARNING_PERCENT) return "bg-status-amber";
  return "bg-primary";
}

type Props = {
  onOpenMonitor: () => void;
  onOpenStorage: () => void;
};

/**
 * Server health at the top of the handheld Home screen: CPU, memory and disk
 * use, and a storage warning when the main disk is running out of space.
 */
export function MobileServerSummary({ onOpenMonitor, onOpenStorage }: Props) {
  const { data: snapshot } = useSystemMetrics();
  const metrics = readSummaryMetrics(snapshot);
  const alert = readStorageAlert(snapshot);

  return (
    <div className="mobile-summary grid gap-3">
      <button
        type="button"
        onClick={onOpenMonitor}
        aria-label={`Server health: ${metrics.map((metric) => `${metric.label} ${formatPercent(metric.percent)}`).join(", ")}. Open Monitor`}
        className="mobile-summary-health grid w-full cursor-pointer touch-manipulation grid-cols-3 gap-3 rounded-[1.375rem] border border-[var(--mobile-divider)] bg-[var(--mobile-panel)] p-4 text-left active:bg-foreground/5 focus-visible:outline-2 focus-visible:outline-primary"
      >
        {metrics.map((metric) => (
          <span key={metric.id} className="flex min-w-0 flex-col gap-1.5">
            <span className="text-xs font-semibold text-muted-foreground">{metric.label}</span>
            <span className="text-[1.375rem] leading-none font-bold tracking-[-0.02em] tabular-nums">{formatPercent(metric.percent)}</span>
            <span aria-hidden="true" className="mobile-summary-bar h-[5px] overflow-hidden rounded-full bg-foreground/10">
              <span className={`block h-full rounded-full ${barTone(metric)}`} style={{ width: `${Math.max(metric.percent ?? 0, 2)}%` }} />
            </span>
          </span>
        ))}
      </button>
      {alert && (
        <button
          type="button"
          onClick={onOpenStorage}
          className={`flex min-h-[3.75rem] w-full cursor-pointer touch-manipulation items-center gap-3 rounded-[1.125rem] border px-3.5 py-2.5 text-left focus-visible:outline-2 focus-visible:outline-primary ${alert.level === "critical" ? "border-status-red/40 bg-status-red/10 active:bg-status-red/15" : "border-status-amber/45 bg-status-amber/12 active:bg-status-amber/20"}`}
        >
          <span aria-hidden="true" className={`grid size-8 shrink-0 place-items-center rounded-[0.6rem] text-white ${alert.level === "critical" ? "bg-status-red" : "bg-[#c27a00]"}`}>
            <WarningRegular className="size-[1.1rem]" />
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-[0.9375rem] font-semibold">{alert.title}</span>
            <span className="text-[0.8125rem] text-muted-foreground [overflow-wrap:anywhere]">{alert.detail}</span>
          </span>
          <ChevronRightRegular aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        </button>
      )}
    </div>
  );
}
