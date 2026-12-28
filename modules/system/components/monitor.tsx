"use client";

import { useWindowHeaderSlots } from "@/components/ui/window-leading-slot";
import type { AppActionTarget } from "@/modules/apps/components/app-grid-presenters";
import type { AppWindowTab } from "@/modules/apps/components/app-window/app-window-model";
import { useInstalledApps } from "@/modules/apps/hooks/useInstalledApps";
import { useStoreCatalog } from "@/modules/apps/hooks/useStoreCatalog";
import type { ContainerStats } from "@/lib/shared/contracts/docker";
import type { MetricsHistoryRange } from "@/lib/shared/contracts/system";
import { METRICS_HISTORY_RANGE_MS, METRICS_HISTORY_SAMPLE_MS, toHistoryPoint } from "@/lib/shared/metrics-history";
import { cn } from "@/lib/utils";
import { MonitorApps } from "@/modules/system/components/monitor/monitor-apps";
import { MonitorBootHistory } from "@/modules/system/components/monitor/monitor-boot-history";
import { MonitorServices } from "@/modules/system/components/monitor/monitor-services";
import { MonitorDisks } from "@/modules/system/components/monitor/monitor-disks";
import { buildMonitorRows, MONITOR_TABS, type MonitorTab } from "@/modules/system/components/monitor/monitor-model";
import { MonitorNetwork } from "@/modules/system/components/monitor/monitor-network";
import { MonitorOverview } from "@/modules/system/components/monitor/monitor-overview";
import { useDockerStats } from "@/modules/system/hooks/useDockerStats";
import { useMetricsHistory } from "@/modules/system/hooks/useMetricsHistory";
import { useSystemMetrics } from "@/modules/system/hooks/useSystemMetrics";
import { useMemo, useState } from "react";
import { createPortal } from "react-dom";

type Snapshot = { stats: ContainerStats[]; at: number };

/**
 * Bytes per second for each container: the stream sends running totals, so
 * keep the previous frame and take the difference. Held in state and updated
 * while rendering a new frame, which is React's way to derive from a change.
 */
function useContainerRates(stats: ContainerStats[]) {
  const [frames, setFrames] = useState<{ previous: Snapshot | null; current: Snapshot | null }>({ previous: null, current: null });
  if (frames.current?.stats !== stats) {
    setFrames({ previous: frames.current, current: { stats, at: Date.now() } });
  }
  return useMemo(() => {
    const rates = new Map<string, number>();
    const { previous, current } = frames;
    if (!previous || !current || current.at <= previous.at) return rates;
    const seconds = (current.at - previous.at) / 1000;
    const before = new Map(previous.stats.map((container) => [container.id, container.networkRx + container.networkTx]));
    for (const container of current.stats) {
      const earlier = before.get(container.id);
      if (earlier === undefined) continue;
      rates.set(container.name, Math.max(0, (container.networkRx + container.networkTx - earlier) / seconds));
    }
    return rates;
  }, [frames]);
}

export type MonitorProps = {
  /** Opens the disk manager, where partitioning and wiping live; the Disks tab only watches. */
  onOpenDiskManager?: () => void;
  /** Opens an installed app's window on one of its tabs. */
  onOpenApp?: (target: AppActionTarget, tab: AppWindowTab) => void;
  onOpenTerminal?: (containerName: string) => void;
};

/** The Monitor window: Overview, Apps, Network and Disks from the canvas, then Services and Boot history. */
export function Monitor({ onOpenDiskManager, onOpenApp, onOpenTerminal }: MonitorProps = {}) {
  const [tab, setTab] = useState<MonitorTab>("overview");
  const [range, setRange] = useState<MetricsHistoryRange>("15m");
  const slots = useWindowHeaderSlots();

  const { data: metrics } = useSystemMetrics();
  const docker = useDockerStats();
  const rates = useContainerRates(docker.stats);
  const installed = useInstalledApps();
  const catalog = useStoreCatalog({ installedOnly: true });

  const livePoint = useMemo(() => (metrics ? toHistoryPoint(metrics, Date.parse(metrics.timestamp)) : null), [metrics]);
  const history = useMetricsHistory(range, livePoint);
  const chart = {
    points: history.points,
    rangeMs: METRICS_HISTORY_RANGE_MS[range],
    // Re-rendered with every live frame, so the window keeps sliding.
    now: livePoint?.t ?? 0,
    gapMs: Math.max(3 * history.intervalSeconds * 1000, 3 * METRICS_HISTORY_SAMPLE_MS),
  };

  const rows = useMemo(
    () =>
      buildMonitorRows({
        stats: docker.stats,
        apps: installed.data ?? [],
        summaries: catalog.data?.apps ?? [],
        rates,
      }),
    [catalog.data?.apps, docker.stats, installed.data, rates],
  );

  const tabs = (
    <div role="tablist" aria-label="Section" className="flex max-w-full gap-0.5 overflow-x-auto rounded-[20px] bg-window-control p-1">
      {MONITOR_TABS.map((item) => (
        <button
          key={item.id}
          type="button"
          role="tab"
          aria-selected={tab === item.id}
          onClick={(event) => {
            setTab(item.id);
            // On a phone the bar scrolls: bring the chosen tab fully into view.
            event.currentTarget.scrollIntoView?.({ block: "nearest", inline: "center" });
          }}
          className={cn(
            "h-8 shrink-0 rounded-2xl px-3 text-sm whitespace-nowrap sm:px-4",
            tab === item.id ? "bg-surface font-extrabold shadow-[0_1px_3px_rgba(17,19,24,0.12)]" : "font-semibold hover:bg-hover",
          )}
        >
          {item.label}
        </button>
      ))}
    </div>
  );

  return (
    <div className="@container/monitor flex h-full min-h-0 flex-col font-sans text-fg">
      {slots.center ? createPortal(<div className="hidden min-w-0 max-w-full md:flex">{tabs}</div>, slots.center) : null}
      <div className={cn("flex justify-center px-3 pt-3", slots.center && "md:hidden")}>{tabs}</div>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-3 py-[22px] @md/monitor:px-6">
        {tab === "overview" ? (
          <MonitorOverview
            metrics={metrics ?? null}
            livePoint={livePoint}
            chart={chart}
            range={range}
            onRange={setRange}
            rows={rows.apps}
            daemonDown={docker.daemonAvailable === false}
          />
        ) : null}
        {tab === "apps" ? (
          <MonitorApps
            rows={rows}
            daemonDown={docker.daemonAvailable === false}
            onOpenApp={onOpenApp}
            onOpenTerminal={onOpenTerminal}
          />
        ) : null}
        {tab === "network" ? (
          <MonitorNetwork metrics={metrics ?? null} livePoint={livePoint} chart={chart} range={range} rows={rows} />
        ) : null}
        {tab === "boot-history" ? <MonitorBootHistory /> : null}
        {tab === "services" ? <MonitorServices /> : null}
        {tab === "disks" ? (
          <MonitorDisks metrics={metrics ?? null} chart={chart} range={range} onOpenStorage={onOpenDiskManager} />
        ) : null}
      </div>
    </div>
  );
}
