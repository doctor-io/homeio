"use client";

import { HomeioIcon } from "@/components/icons/homeio-icon";
import type { HomeioIconName } from "@/components/icons/icon-assets";
import { StatusChip } from "@/components/ui/status-chip";
import type { DiskMonitorEntry } from "@/lib/shared/contracts/disks";
import type { MetricsHistoryRange, SystemMetricsSnapshot } from "@/lib/shared/contracts/system";
import { cn } from "@/lib/utils";
import { TimeChart } from "@/modules/system/components/monitor/monitor-chart";
import type { ChartFrame } from "@/modules/system/components/monitor/monitor-overview";
import { CARD, rangeLabel } from "@/modules/system/components/monitor/monitor-parts";
import { useDiskMonitor } from "@/modules/system/hooks/useDiskMonitor";

const BAR_COLORS = ["#1A66E0", "#8B5CF6", "#F59E0B", "#16A34A"];

export function diskSize(bytes: number | null) {
  if (bytes === null) return null;
  return bytes >= 1e12 ? `${(bytes / 1e12).toFixed(bytes >= 1e13 ? 0 : 1)} TB` : `${Math.round(bytes / 1e9)} GB`;
}

export function diskIcon(disk: DiskMonitorEntry): HomeioIconName {
  if (disk.isRemovable || disk.mediaType === "removable" || disk.transport === "usb") return "usb-drive";
  return disk.mediaType === "hdd" ? "data-disk" : "disk-nvme";
}

/** What a disk is for, from where its partitions are mounted. */
export function diskRole(disk: DiskMonitorEntry) {
  const mounts = disk.partitions.map((partition) => partition.mountpoint ?? "");
  if (mounts.includes("/")) return "system";
  const data = mounts.find((mount) => mount.startsWith("/DATA"));
  if (data) return data;
  if (disk.isRemovable || disk.transport === "usb") return "USB";
  return null;
}

/** Used and total from the volumes the server measured on this disk's partitions. */
export function diskUsage(disk: DiskMonitorEntry, volumes: NonNullable<SystemMetricsSnapshot["storage"]>["volumes"]) {
  const mine = (volumes ?? []).filter((volume) => {
    const device = volume.device.replace(/^\/dev\//, "");
    return device === disk.name || disk.partitions.some((partition) => partition.name === device);
  });
  if (mine.length === 0) return null;
  const used = mine.reduce((sum, volume) => sum + volume.usedBytes, 0);
  const total = mine.reduce((sum, volume) => sum + volume.totalBytes, 0);
  return total > 0 ? { used, total, percent: (used / total) * 100 } : null;
}

function DiskCard({ disk, index, volumes }: { disk: DiskMonitorEntry; index: number; volumes: NonNullable<SystemMetricsSnapshot["storage"]>["volumes"] }) {
  const health =
    disk.health === "healthy"
      ? { tone: "ok" as const, label: "Healthy" }
      : disk.health === "degraded"
        ? { tone: "danger" as const, label: "Failing" }
        : { tone: "warn" as const, label: "No SMART data" };
  const used = diskUsage(disk, volumes);
  const model = [[disk.vendor, disk.model].filter(Boolean).join(" ") || null, diskSize(disk.sizeBytes), diskRole(disk)].filter(Boolean).join(" · ");
  const mbps = (value: number | null) => (value === null ? "—" : `${(value / 1e6).toFixed(value >= 1e7 ? 0 : 1)} MB/s`);
  const stats = [
    { k: "Read", v: mbps(disk.readBytesPerSec) },
    { k: "Write", v: mbps(disk.writeBytesPerSec) },
    disk.temperatureCelsius !== null
      ? { k: "Temperature", v: `${Math.round(disk.temperatureCelsius)} °C` }
      : { k: "File system", v: disk.partitions.find((partition) => partition.fstype)?.fstype ?? "—" },
    { k: "Powered on", v: disk.powerOnHours !== null ? `${disk.powerOnHours.toLocaleString()} h` : "—" },
  ];

  return (
    <article aria-label={disk.name} className={cn(CARD, "flex min-w-0 flex-col gap-3 px-5 py-[18px]")}>
      <div className="flex items-start justify-between gap-2">
        <span className="flex min-w-0 items-center gap-3">
          <HomeioIcon name={diskIcon(disk)} size={48} />
          <span className="flex min-w-0 flex-col">
            <span className="truncate text-lg font-extrabold">{disk.name}</span>
            <span className="truncate text-[13px] font-semibold text-fg-2">{model || disk.device}</span>
          </span>
        </span>
        <StatusChip tone={health.tone} className="h-[26px] shrink-0 px-2.5 text-xs">
          {health.label}
        </StatusChip>
      </div>
      <div className="h-2.5 overflow-hidden rounded-[5px] bg-line">
        <div
          className="h-full rounded-[5px]"
          style={{ width: `${used ? Math.max(1, used.percent) : 0}%`, background: BAR_COLORS[index % BAR_COLORS.length] }}
        />
      </div>
      <span className="text-sm font-bold">
        {used ? `${diskSize(used.used)} used · ${diskSize(used.total - used.used)} free` : "Not mounted here"}
      </span>
      <div className="grid grid-cols-2 gap-2">
        {stats.map((stat) => (
          <span key={stat.k} className="flex min-w-0 flex-col rounded-[14px] bg-bg px-3 py-2.5">
            <span className="text-xs font-bold text-fg-2">{stat.k}</span>
            <span className="truncate text-base font-extrabold tabular-nums">{stat.v}</span>
          </span>
        ))}
      </div>
    </article>
  );
}

export function MonitorDisks({
  metrics,
  chart,
  range,
  onOpenStorage,
}: {
  metrics: SystemMetricsSnapshot | null;
  chart: ChartFrame;
  range: MetricsHistoryRange;
  onOpenStorage?: () => void;
}) {
  const monitor = useDiskMonitor(true);
  const disks = monitor.data?.disks ?? [];
  const volumes = metrics?.storage?.volumes;

  return (
    <>
      <div className="flex shrink-0 items-center gap-3">
        <h1 className="flex-1 text-[30px] leading-tight font-extrabold tracking-[-0.02em]">Disks</h1>
        {onOpenStorage ? (
          <button type="button" onClick={onOpenStorage} className="h-11 rounded-full bg-surface-2 px-[18px] text-sm font-bold hover:bg-surface-3">
            Open Storage
          </button>
        ) : null}
      </div>
      {monitor.isLoading ? (
        <p className="text-sm font-semibold text-fg-2">Finding the disks…</p>
      ) : monitor.error ? (
        <p className="rounded-2xl bg-warn-soft px-4 py-3 text-sm font-semibold text-warn-ink">
          {monitor.error instanceof Error ? monitor.error.message : "The disks couldn’t be read."}
        </p>
      ) : disks.length === 0 ? (
        <p className="text-sm font-semibold text-fg-2">{monitor.data?.unavailableReason ?? "No disks found."}</p>
      ) : (
        <div className="grid shrink-0 grid-cols-1 gap-3 @2xl/monitor:grid-cols-2 @5xl/monitor:grid-cols-3">
          {disks.map((disk, index) => (
            <DiskCard key={disk.name} disk={disk} index={index} volumes={volumes} />
          ))}
        </div>
      )}
      <span className="text-base font-extrabold">Read and write · {rangeLabel(range)}</span>
      <div className={cn(CARD, "flex min-h-[180px] flex-1 flex-col px-[18px] py-4")}>
        <TimeChart
          {...chart}
          height={160}
          label="Disk read and write over time"
          className="min-h-0 flex-1 text-fg"
          lines={[
            { key: "diskReadMBps", label: "Read", stroke: "#8B5CF6", fill: "rgba(139,92,246,0.14)" },
            { key: "diskWriteMBps", label: "Write", stroke: "#E08A00" },
          ]}
        />
        <span className="flex gap-4 pt-2 text-xs font-bold text-fg-2">
          <span className="flex items-center gap-1.5"><span className="size-2 rounded-full bg-[#8B5CF6]" />Read</span>
          <span className="flex items-center gap-1.5"><span className="size-2 rounded-full bg-[#E08A00]" />Write</span>
        </span>
      </div>
    </>
  );
}
