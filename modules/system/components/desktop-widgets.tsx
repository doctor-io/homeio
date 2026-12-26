"use client";

import { AppTile, HomeioIcon } from "@/components/icons/homeio-icon";
import type { HomeioIconName } from "@/components/icons/icon-assets";
import { useDesktopPreferences } from "@/hooks/useDesktopPreferences";
import { DESKTOP_WIDGETS, type DesktopWidgetId } from "@/lib/desktop/appearance";
import { useReorder } from "@/hooks/useReorder";
import { Minus } from "@/components/icons/platform-icons";
import { formatShortTime } from "@/lib/desktop/clock-format";
import { cn } from "@/lib/utils";
import { useInstalledApps } from "@/modules/apps/hooks/useInstalledApps";
import { appStatusView } from "@/modules/apps/lib/app-status";
import { nextBackupAt, useBackupsState } from "@/modules/system/hooks/useQuickStatus";
import { useSystemMetrics } from "@/modules/system/hooks/useSystemMetrics";
import { useSystemUpdateStatus } from "@/modules/system/hooks/useSystemUpdateStatus";
import { useEffect, useMemo, useRef, useState } from "react";

// The right-hand widget column from the "Desktop and widgets" board: a two
// column grid of glass cards, 164px rows, over the wallpaper.

const DOT_COLOURS = {
  ok: "bg-ok",
  neutral: "bg-fg-3",
  info: "bg-accent-fill",
  warn: "bg-warn",
  danger: "bg-danger",
} as const;

type DesktopWidgetsProps = {
  onOpen: (target: "files" | "monitor" | "launcher" | "backups") => void;
  /** The apps are already on the desktop as icons. */
  hideApps?: boolean;
  order?: DesktopWidgetId[];
  hidden?: DesktopWidgetId[];
  /** "Edit home screen": widgets wiggle, drag into a new order and can be taken off. */
  editing?: boolean;
  onReorder?: (order: DesktopWidgetId[]) => void;
  onHide?: (id: DesktopWidgetId) => void;
};

const WIDE = new Set<DesktopWidgetId>(["apps", "network"]);

export const WIDGET_LABELS: Record<DesktopWidgetId, { label: string; hint: string; icon: HomeioIconName }> = {
  storage: { label: "Storage", hint: "Space used and free on the data disk", icon: "storage" },
  system: { label: "System", hint: "CPU, memory, GPU and temperature", icon: "system" },
  apps: { label: "Apps", hint: "Your apps and what needs attention", icon: "apps" },
  backup: { label: "Next backup", hint: "When the next backup runs", icon: "backup" },
  uptime: { label: "Uptime", hint: "How long the server has been up", icon: "monitor" },
  network: { label: "Network", hint: "Download and upload, last minutes", icon: "network" },
};

export function DesktopWidgets({
  onOpen,
  hideApps = false,
  order = [...DESKTOP_WIDGETS],
  hidden = [],
  editing = false,
  onReorder,
  onHide,
}: DesktopWidgetsProps) {
  const shown = order.filter((id) => !hidden.includes(id) && !(id === "apps" && hideApps));
  // Hidden widgets keep their place at the end, so adding one back puts it last.
  const reorder = useReorder(shown, (next) => onReorder?.([...next, ...order.filter((id) => !next.includes(id))]), editing);
  const widget: Record<DesktopWidgetId, React.ReactNode> = {
    storage: <StorageWidget onOpen={() => onOpen("files")} />,
    system: <SystemWidget onOpen={() => onOpen("monitor")} />,
    apps: <AppsWidget onOpen={() => onOpen("launcher")} />,
    backup: <BackupWidget onOpen={() => onOpen("backups")} />,
    uptime: <UptimeWidget />,
    network: <NetworkWidget onOpen={() => onOpen("monitor")} />,
  };

  return (
    <aside
      aria-label="Widgets"
      className="grid w-[344px] auto-rows-[164px] grid-cols-2 gap-4 font-sans text-fg tabular-nums"
    >
      {reorder.order.map((id) => {
        const lifted = reorder.dragging === id;
        return (
          <div
            key={id}
            {...reorder.itemProps(id)}
            className={cn(
              "relative grid",
              WIDE.has(id) && "col-span-2",
              editing && "cursor-grab",
              editing && !lifted && "animate-homeio-jiggle-soft",
              lifted && "rounded-[24px] border-2 border-dashed border-white/80 bg-white/15",
            )}
          >
            <div className={cn("grid", editing && "pointer-events-none", lifted && "invisible")}>{widget[id]}</div>
            {editing && !lifted ? (
              <button
                type="button"
                aria-label={`Remove the ${WIDGET_LABELS[id].label} widget`}
                onClick={() => onHide?.(id)}
                className="absolute -top-[9px] -left-[9px] z-10 flex size-7 items-center justify-center rounded-full bg-surface text-fg shadow-[0_2px_8px_rgba(0,0,0,0.25)]"
              >
                <Minus className="size-3" strokeWidth={3} />
              </button>
            ) : null}
          </div>
        );
      })}
    </aside>
  );
}

function Card({
  label,
  icon,
  wide = false,
  onOpen,
  className,
  children,
}: {
  label: string;
  icon?: HomeioIconName;
  wide?: boolean;
  onOpen?: () => void;
  className?: string;
  children: React.ReactNode;
}) {
  const body = (
    <>
      {icon ? (
        <span className="flex items-center gap-2 text-[13px] font-bold text-fg-2">
          <HomeioIcon name={icon} size={22} lift={Boolean(onOpen)} />
          {label}
        </span>
      ) : null}
      {children}
    </>
  );
  const classes = cn(
    "glass-card flex flex-col rounded-[24px] px-4 py-3.5 text-left",
    wide && "col-span-2",
    onOpen && "transition-transform duration-150 hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40",
    className,
  );
  return onOpen ? (
    <button type="button" aria-label={label} className={classes} onClick={onOpen}>
      {body}
    </button>
  ) : (
    <section aria-label={label} className={classes}>
      {body}
    </section>
  );
}

function formatBytes(bytes: number | null | undefined) {
  if (typeof bytes !== "number" || !Number.isFinite(bytes)) return "--";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return `${value >= 100 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

function StorageWidget({ onOpen }: { onOpen: () => void }) {
  const { data: metrics } = useSystemMetrics();
  const storage = metrics?.storage;
  const used = Math.round(storage?.usedPercent ?? 0);
  const full = used >= 90;
  const circumference = 2 * Math.PI * 23;
  return (
    <Card label="Storage" icon="storage" onOpen={onOpen} className="justify-between">
      <span className="flex items-center gap-3">
        <svg width="58" height="58" viewBox="0 0 58 58" aria-hidden>
          <circle cx="29" cy="29" r="23" fill="none" className="stroke-surface-3" strokeWidth="9" />
          <circle
            cx="29"
            cy="29"
            r="23"
            fill="none"
            stroke={full ? "var(--danger)" : "var(--accent-fill)"}
            strokeWidth="9"
            strokeLinecap="round"
            strokeDasharray={`${(circumference * used) / 100} ${circumference}`}
            transform="rotate(-90 29 29)"
          />
        </svg>
        <span className="text-2xl leading-none font-extrabold tracking-[-0.02em]">
          {storage ? used : "--"}
          <span className="text-[15px]">%</span>
        </span>
      </span>
      <span className="text-[13px] font-semibold">
        <span className={cn("font-extrabold", full && "text-danger-ink")}>
          {formatBytes(storage?.availableBytes)}
        </span>{" "}
        <span className="text-fg-2">free</span>
      </span>
    </Card>
  );
}

function SystemWidget({ onOpen }: { onOpen: () => void }) {
  const { data: metrics } = useSystemMetrics();
  const temperature = metrics?.temperature.mainCelsius;
  const meters = [
    { label: "CPU", value: metrics?.cpu.normalizedPercent, colour: "bg-accent-fill", suffix: "%" },
    { label: "Memory", value: metrics?.memory.usedPercent, colour: "bg-[var(--violet)]", suffix: "%" },
    // Only on hosts whose GPU reports utilisation, so other machines keep three rows.
    ...(metrics?.gpu?.usagePercent != null
      ? [{ label: "GPU", value: metrics.gpu.usagePercent, colour: "bg-[var(--pink)]", suffix: "%" }]
      : []),
    { label: "Temp", value: temperature, colour: "bg-warn", suffix: "°" },
  ];
  const compact = meters.length > 3;
  return (
    <Card label="System" icon="system" onOpen={onOpen} className={compact ? "gap-[10px]" : "gap-[7px]"}>
      {meters.map((meter) => {
        const known = typeof meter.value === "number" && Number.isFinite(meter.value);
        const pct = known ? Math.max(0, Math.min(100, Math.round(meter.value as number))) : 0;
        if (compact) {
          // Four meters do not fit the 164px cell stacked, so each takes one line.
          return (
            <span key={meter.label} className="grid grid-cols-[52px_1fr_36px] items-center gap-2 text-[13px]">
              <span className="font-semibold">{meter.label}</span>
              <span className="h-1.5 rounded-full bg-surface-3">
                <span className={cn("block h-1.5 rounded-full", meter.colour)} style={{ width: `${pct}%` }} />
              </span>
              <span className="text-right font-extrabold">{known ? `${pct}${meter.suffix}` : "--"}</span>
            </span>
          );
        }
        return (
          <span key={meter.label} className="flex flex-col gap-1">
            <span className="flex justify-between text-[13px]">
              <span className="font-semibold">{meter.label}</span>
              <span className="font-extrabold">{known ? `${pct}${meter.suffix}` : "--"}</span>
            </span>
            <span className="h-1.5 rounded-full bg-surface-3">
              <span className={cn("block h-1.5 rounded-full", meter.colour)} style={{ width: `${pct}%` }} />
            </span>
          </span>
        );
      })}
    </Card>
  );
}

function AppsWidget({ onOpen }: { onOpen: () => void }) {
  const { data: apps } = useInstalledApps();
  const views = useMemo(
    () => (apps ?? []).map((app) => ({ app, view: appStatusView(app) })),
    [apps],
  );
  const running = views.filter((entry) => entry.view.running).length;
  const attention = views.find((entry) => entry.view.attention);
  // Problems first, so a crashed app is never pushed out of the five shown.
  const shown = [...views].sort((a, b) => Number(b.view.attention) - Number(a.view.attention)).slice(0, 5);

  return (
    <Card label="Apps" wide onOpen={onOpen} className="justify-between">
      <span className="flex items-baseline justify-between">
        <span className="flex items-center gap-2 text-[13px] font-bold text-fg-2">
          <HomeioIcon name="apps" size={22} lift />
          Apps
        </span>
        <span className="text-[13px] font-bold">
          {apps ? `${running} running` : ""}
        </span>
      </span>
      {shown.length > 0 ? (
        // Five fixed slots: two apps sit on the left, not pushed to both edges.
        <span className="grid grid-cols-5 gap-x-1.5">
          {shown.map(({ app, view }) => (
            <span key={app.id} className="flex min-w-0 flex-col items-center gap-1.5">
              <span className="relative">
                <AppTile src={app.logoUrl} size={46} lift />
                <span
                  aria-hidden
                  className={cn(
                    "absolute -right-[3px] -bottom-[3px] size-3 rounded-full border-[2.5px] border-surface",
                    DOT_COLOURS[view.tone],
                  )}
                />
              </span>
              {/* "Music Assistant" goes on two lines; a single long word is cut. */}
              <span
                className={cn(
                  "max-w-full text-center text-[11.5px] leading-[1.15] font-semibold",
                  app.name.includes(" ") ? "line-clamp-2" : "truncate",
                )}
              >
                {app.name}
              </span>
            </span>
          ))}
        </span>
      ) : (
        <span className="text-sm font-semibold text-fg-2">
          {apps ? "No apps yet. Open the launcher to add one." : "Loading…"}
        </span>
      )}
      <span className="truncate text-xs font-semibold text-fg-2">
        {attention ? (
          <span className="text-warn-ink">
            {attention.app.name}: {attention.view.label.toLowerCase()}
          </span>
        ) : (
          `${views.length} installed`
        )}
      </span>
    </Card>
  );
}

function BackupWidget({ onOpen }: { onOpen: () => void }) {
  const { data } = useBackupsState();
  const next = nextBackupAt(data?.settings);
  const { timeFormat } = useDesktopPreferences().preferences;
  const last = data?.backups
    .filter((backup) => backup.status === "completed")
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];

  const dayLabel = next
    ? isSameDay(next, new Date())
      ? "Tonight"
      : next.toLocaleDateString(undefined, { weekday: "long" })
    : null;

  return (
    <Card label="Next backup" icon="backup" onOpen={onOpen} className="justify-between">
      <span className="flex flex-col gap-0.5">
        <span className="text-[26px] leading-none font-extrabold tracking-[-0.02em]">
          {next ? formatShortTime(next, timeFormat) : "Off"}
        </span>
        <span className="text-[13px] font-semibold">{dayLabel ?? "Not scheduled"}</span>
      </span>
      <span className="truncate text-xs font-semibold text-ok-ink">
        {last ? `Last: ${formatBytes(last.sizeBytes)}, ${relativeDay(new Date(last.createdAt))}` : (
          <span className="text-fg-2">No backup yet</span>
        )}
      </span>
    </Card>
  );
}

function UptimeWidget() {
  const { data: metrics } = useSystemMetrics();
  const { data: updates } = useSystemUpdateStatus();
  const seconds = metrics?.uptimeSeconds ?? null;
  const since = seconds !== null ? new Date(Date.now() - seconds * 1000) : null;
  return (
    <Card label="Uptime" className="justify-between">
      <span className="flex items-center gap-[7px] text-[13px] font-bold text-ok-ink">
        <span className="animate-homeio-pulse size-2 rounded-full bg-ok" />
        Online
      </span>
      <span className="flex flex-col gap-0.5">
        <span className="text-[26px] leading-none font-extrabold tracking-[-0.02em]">
          {seconds !== null ? formatUptime(seconds) : "--"}
        </span>
        <span className="text-[13px] font-semibold">
          {since ? `up since ${since.toLocaleDateString(undefined, { weekday: "long" })}` : ""}
        </span>
      </span>
      <span className="text-xs font-semibold text-fg-2">
        {updates?.currentVersion ? `Homeio ${updates.currentVersion}` : "Homeio"}
      </span>
    </Card>
  );
}

const HISTORY_POINTS = 30;

function NetworkWidget({ onOpen }: { onOpen: () => void }) {
  const { data: metrics } = useSystemMetrics();
  const [history, setHistory] = useState<{ down: number; up: number }[]>([]);
  const lastTimestamp = useRef<string | null>(null);
  const down = metrics?.wifi.downloadMbps;
  const up = metrics?.wifi.uploadMbps;

  // The metrics stream gives one reading at a time; keep the last minute or so
  // so the card can draw a line instead of a number.
  useEffect(() => {
    if (!metrics || metrics.timestamp === lastTimestamp.current) return;
    lastTimestamp.current = metrics.timestamp;
    setHistory((previous) =>
      [...previous, { down: down ?? 0, up: up ?? 0 }].slice(-HISTORY_POINTS),
    );
  }, [metrics, down, up]);

  return (
    <Card label="Network" wide onOpen={onOpen} className="gap-1.5 pb-3">
      <span className="flex items-baseline gap-4">
        <span className="flex flex-1 items-center gap-2 text-[13px] font-bold text-fg-2">
          <HomeioIcon name="network" size={22} lift />
          Network
        </span>
        <span className="text-[13px] font-semibold">
          <span className="text-ok-ink">↓</span> <span className="font-extrabold">{formatRate(down)}</span> Mbps
        </span>
        <span className="text-[13px] font-semibold">
          <span className="text-accent-ink">↑</span> <span className="font-extrabold">{formatRate(up)}</span> Mbps
        </span>
      </span>
      <Sparkline points={history} />
    </Card>
  );
}

function Sparkline({ points }: { points: { down: number; up: number }[] }) {
  const width = 300;
  const height = 96;
  const [hover, setHover] = useState<number | null>(null);
  if (points.length < 2) {
    return <span className="block h-24 rounded-xl bg-hover" aria-hidden />;
  }
  const max = Math.max(1, ...points.map((p) => Math.max(p.down, p.up)));
  const step = width / (HISTORY_POINTS - 1);
  const offset = (HISTORY_POINTS - points.length) * step;
  const line = (key: "down" | "up") =>
    points
      .map((p, i) => `${i === 0 ? "M" : "L"}${(offset + i * step).toFixed(1)},${(height - 6 - (p[key] / max) * (height - 16)).toFixed(1)}`)
      .join(" ");
  const down = line("down");
  const shown = hover === null ? null : points[hover];
  const left = hover === null ? 0 : ((offset + hover * step) / width) * 100;
  const peak = (key: "down" | "up") => Math.max(...points.map((p) => p[key]));
  return (
    // Hovering reads the sample under the pointer and the peaks, as in Monitor.
    <div
      className="relative"
      onPointerMove={(event) => {
        const box = event.currentTarget.getBoundingClientRect();
        const index = Math.round((((event.clientX - box.left) / box.width) * width - offset) / step);
        setHover(Math.min(points.length - 1, Math.max(0, index)));
      }}
      onPointerLeave={() => setHover(null)}
    >
      <svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden className="block">
        <path d={`${down} L${width},${height} L${offset},${height} Z`} fill="rgba(34, 197, 94, 0.18)" />
        <path d={down} fill="none" stroke="#22A05A" strokeWidth="2.4" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        <path d={line("up")} fill="none" stroke="var(--accent-fill)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      </svg>
      {shown ? (
        <>
          <span aria-hidden className="pointer-events-none absolute inset-y-0 w-px bg-current opacity-25" style={{ left: `${left}%` }} />
          <span
            role="status"
            className={cn(
              "pointer-events-none absolute top-0 flex flex-col rounded-xl bg-surface px-2.5 py-1.5 text-xs font-bold whitespace-nowrap shadow-[var(--shadow-float)]",
              left > 55 ? "-translate-x-[calc(100%+8px)]" : "translate-x-2",
            )}
            style={{ left: `${left}%` }}
          >
            <span>
              <span className="text-ok-ink">↓</span> {formatRate(shown.down)} · <span className="text-accent-ink">↑</span> {formatRate(shown.up)} Mbps
            </span>
            <span className="font-semibold text-fg-3">
              max ↓ {formatRate(peak("down"))} · ↑ {formatRate(peak("up"))}
            </span>
          </span>
        </>
      ) : null}
    </div>
  );
}

function formatRate(value: number | null | undefined) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "--";
  return value >= 100 ? Math.round(value).toString() : value.toFixed(1);
}

function formatUptime(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes % 60}m`;
  return `${minutes}m`;
}

function isSameDay(a: Date, b: Date) {
  return a.toDateString() === b.toDateString();
}

function relativeDay(date: Date) {
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (isSameDay(date, today)) return "today";
  if (isSameDay(date, yesterday)) return "yesterday";
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}
