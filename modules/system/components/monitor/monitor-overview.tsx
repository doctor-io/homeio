"use client";

import { HomeioIcon } from "@/components/icons/homeio-icon";
import type { HomeioIconName } from "@/components/icons/icon-assets";
import { hasAnyValue, seriesStats } from "@/lib/client/metrics-history";
import type { MetricsHistoryPoint, MetricsHistoryRange, SystemMetricsSnapshot } from "@/lib/shared/contracts/system";
import { cn } from "@/lib/utils";
import { useBackupsState } from "@/modules/system/hooks/useQuickStatus";
import { TimeChart, type ChartLine } from "@/modules/system/components/monitor/monitor-chart";
import {
  formatMemory,
  formatUptime,
  formatWhen,
  healthTitle,
  upFor,
  type MonitorRow,
} from "@/modules/system/components/monitor/monitor-model";
import { CARD, PageTitle, RangeSwitch, RowLogo, RowStatus } from "@/modules/system/components/monitor/monitor-parts";

export type ChartFrame = { points: MetricsHistoryPoint[]; rangeMs: number; now: number; gapMs: number };

const GB = 1024 ** 3;
const OVERVIEW_ROWS = 8;

function ChartCard({
  icon,
  label,
  value,
  unit,
  foot,
  lines,
  chart,
  max,
}: {
  icon: HomeioIconName;
  label: string;
  value: string;
  unit: string;
  foot: string;
  lines: ChartLine[];
  chart: ChartFrame;
  max?: number;
}) {
  return (
    <article aria-label={label} className={cn(CARD, "flex min-w-0 flex-col gap-1 px-[18px] pt-4 pb-3")}>
      <span className="flex items-center gap-2 text-sm font-bold text-fg-2">
        <HomeioIcon name={icon} size={26} />
        {label}
      </span>
      <span className="flex items-baseline gap-1.5">
        <span className="text-[32px] leading-tight font-extrabold tracking-[-0.02em] tabular-nums">{value}</span>
        <span className="truncate text-sm font-semibold text-fg-2">{unit}</span>
      </span>
      <TimeChart {...chart} lines={lines} max={max} label={`${label} over time`} className="mt-1 text-fg" />
      <span className="truncate text-xs font-semibold text-fg-2">{foot}</span>
    </article>
  );
}

const one = (value: number | null, digits = 0) => (value === null ? "—" : value.toFixed(digits));

export function MonitorOverview({
  metrics,
  livePoint,
  chart,
  range,
  onRange,
  rows,
  daemonDown,
}: {
  metrics: SystemMetricsSnapshot | null;
  livePoint: MetricsHistoryPoint | null;
  chart: ChartFrame;
  range: MetricsHistoryRange;
  onRange: (range: MetricsHistoryRange) => void;
  rows: MonitorRow[];
  daemonDown: boolean;
}) {
  const backups = useBackupsState();
  const lastBackup = (backups.data?.backups ?? [])
    .filter((backup) => backup.status === "completed")
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];

  const cpu = seriesStats(chart.points, "cpuPercent");
  const memory = seriesStats(chart.points, "memoryPercent");
  const temperature = seriesStats(chart.points, "temperatureCelsius");
  const download = seriesStats(chart.points, "downloadMbps");
  const gpu = seriesStats(chart.points, "gpuPercent");
  // A GPU card only on hosts whose GPU reports utilisation; others keep four cards.
  const hasGpu = metrics?.gpu?.usagePercent != null || hasAnyValue(chart.points, "gpuPercent");
  const totalMemory = metrics?.memory.totalBytes ?? null;
  const hasTemperature = livePoint?.temperatureCelsius != null || hasAnyValue(chart.points, "temperatureCelsius");

  const running = rows.filter((row) => row.status.running).length;
  const attention = rows.filter((row) => row.status.attention);
  const subtitle = [
    `${running} ${running === 1 ? "app" : "apps"} running`,
    metrics ? `up ${formatUptime(metrics.uptimeSeconds)}` : null,
    lastBackup ? `last backup ${formatWhen(lastBackup.createdAt)}` : backups.data ? "no backup yet" : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <>
      <PageTitle
        title={healthTitle({ attention, storagePercent: metrics?.storage?.usedPercent ?? null, memoryPercent: metrics?.memory.totalBytes ? (metrics.memory.usedBytes / metrics.memory.totalBytes) * 100 : null, daemonDown })}
        subtitle={subtitle}
      >
        <RangeSwitch range={range} onChange={onRange} />
      </PageTitle>

      <div
        className={cn(
          "grid shrink-0 grid-cols-1 gap-3 @2xl/monitor:grid-cols-2",
          hasGpu ? "@4xl/monitor:grid-cols-3 @6xl/monitor:grid-cols-5" : "@5xl/monitor:grid-cols-4",
        )}
      >
        <ChartCard
          icon="metric-cpu"
          label="CPU"
          value={one(livePoint?.cpuPercent ?? null)}
          unit="%"
          foot={cpu.average === null ? "No samples yet" : `Average ${cpu.average.toFixed(0)}% · peak ${(cpu.peak ?? 0).toFixed(0)}%`}
          lines={[{ key: "cpuPercent", label: "CPU", stroke: "#1A66E0", fill: "rgba(26,102,224,0.12)" }]}
          chart={chart}
          max={100}
        />
        <ChartCard
          icon="metric-memory"
          label="Memory"
          value={metrics ? (metrics.memory.usedBytes / GB).toFixed(1) : "—"}
          unit={totalMemory ? `of ${Math.round(totalMemory / GB)} GB` : "GB"}
          foot={memory.peak !== null && totalMemory ? `Peak ${((memory.peak / 100) * (totalMemory / GB)).toFixed(1)} GB` : "No samples yet"}
          lines={[{ key: "memoryPercent", label: "Memory", stroke: "#8B5CF6", fill: "rgba(139,92,246,0.12)" }]}
          chart={chart}
          max={100}
        />
        {hasGpu ? (
          <ChartCard
            icon="metric-cpu"
            label="GPU"
            value={one(livePoint?.gpuPercent ?? null)}
            unit="%"
            foot={gpu.average === null ? "No samples yet" : `Average ${gpu.average.toFixed(0)}% · peak ${(gpu.peak ?? 0).toFixed(0)}%`}
            lines={[{ key: "gpuPercent", label: "GPU", stroke: "#0D9488", fill: "rgba(13,148,136,0.12)" }]}
            chart={chart}
            max={100}
          />
        ) : null}
        <ChartCard
          icon="metric-temperature"
          label="Temperature"
          value={one(livePoint?.temperatureCelsius ?? null)}
          unit="°C"
          foot={
            hasTemperature && temperature.average !== null
              ? `Average ${temperature.average.toFixed(0)} °C · max ${(temperature.peak ?? 0).toFixed(0)} °C`
              : "No temperature sensor on this machine"
          }
          lines={[{ key: "temperatureCelsius", label: "Temperature", stroke: "#E08A00", fill: "rgba(245,158,11,0.14)" }]}
          chart={chart}
        />
        <ChartCard
          icon="category-networking"
          label="Network"
          value={one(livePoint?.downloadMbps ?? null, 1)}
          unit="Mbps down"
          foot={`Upload ${one(livePoint?.uploadMbps ?? null, 1)} Mbps · peak ${one(download.peak, 0)} Mbps`}
          lines={[{ key: "downloadMbps", label: "Download", stroke: "#16A34A", fill: "rgba(22,163,74,0.12)" }]}
          chart={chart}
        />
      </div>

      <article aria-label="Apps" className={cn(CARD, "flex shrink-0 flex-col px-5 py-1.5")}>
        <div className="grid h-[42px] grid-cols-[2.2fr_1.2fr_1fr_1fr_1fr] items-center border-b border-line text-[13px] font-bold text-fg-2">
          <span>App</span>
          <span>Status</span>
          <span>CPU</span>
          <span>Memory</span>
          <span>Up for</span>
        </div>
        {rows.length === 0 ? (
          <p className="py-6 text-center text-sm font-semibold text-fg-2">
            {daemonDown ? "Docker isn’t answering, so app activity can’t be read." : "No apps installed yet."}
          </p>
        ) : (
          rows.slice(0, OVERVIEW_ROWS).map((row) => (
            <div
              key={row.key}
              className="grid h-[50px] grid-cols-[2.2fr_1.2fr_1fr_1fr_1fr] items-center border-b border-line text-[15px] last:border-b-0"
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
              <span className="font-semibold text-fg-2">{upFor(row.statusLine) ?? "—"}</span>
            </div>
          ))
        )}
      </article>
    </>
  );
}
