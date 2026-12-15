"use client";

import { smoothPath } from "@/lib/client/smooth-path";
import type { MetricsHistoryPoint } from "@/lib/shared/contracts/system";
import { cn } from "@/lib/utils";
import { useState } from "react";

type MetricKey = Exclude<keyof MetricsHistoryPoint, "t">;

export type ChartLine = {
  key: MetricKey;
  label: string;
  stroke: string;
  /** Only the first line of a chart is filled, as on the canvas. */
  fill?: string;
};

const WIDTH = 600;

const UNITS: Record<MetricKey, string> = {
  cpuPercent: "%",
  memoryPercent: "%",
  temperatureCelsius: " °C",
  gpuPercent: "%",
  downloadMbps: " Mbps",
  uploadMbps: " Mbps",
  diskReadMBps: " MB/s",
  diskWriteMBps: " MB/s",
};

export function formatMetric(key: MetricKey, value: number | null) {
  if (value === null) return "—";
  return `${value.toFixed(value < 10 && value !== 0 ? 1 : 0)}${UNITS[key]}`;
}

/**
 * A history chart the way the canvas draws them: no axes, a soft filled line
 * per metric over the chosen time range, broken where samples are missing.
 * Hovering shows the sample under the pointer, and the range's low and high.
 */
export function TimeChart({
  points,
  lines,
  rangeMs,
  now,
  gapMs,
  height = 84,
  max,
  label,
  className,
}: {
  points: MetricsHistoryPoint[];
  lines: ChartLine[];
  rangeMs: number;
  now: number;
  gapMs: number;
  height?: number;
  /** Fixed top of the scale (100 for percentages); otherwise the data sets it. */
  max?: number;
  label: string;
  className?: string;
}) {
  const start = now - rangeMs;
  const visible = points.filter((point) => point.t >= start);
  const top =
    max ??
    Math.max(
      1e-6,
      ...visible.flatMap((point) => lines.map((line) => point[line.key] ?? 0)),
    ) * 1.15;
  const x = (t: number) => ((t - start) / rangeMs) * WIDTH;
  const y = (value: number) => height - 2 - (Math.min(value, top) / top) * (height - 8);

  const paths = lines.map((line) => {
    // Runs of consecutive samples; a missing value or a long silence breaks the line.
    const runs: [number, number][][] = [];
    let current: [number, number][] = [];
    let lastT: number | null = null;
    for (const point of visible) {
      const value = point[line.key];
      if (value === null || (lastT !== null && point.t - lastT > gapMs)) {
        if (current.length) runs.push(current);
        current = [];
      }
      if (value !== null) current.push([x(point.t), y(value)]);
      lastT = point.t;
    }
    if (current.length) runs.push(current);
    return {
      line,
      runs: runs.map((run) => ({ d: smoothPath(run)!, from: run[0]![0], to: run[run.length - 1]![0] })),
    };
  });
  const empty = paths.every((path) => path.runs.length === 0);
  const [hoverT, setHoverT] = useState<number | null>(null);
  const hovered =
    hoverT === null
      ? null
      : visible.reduce<MetricsHistoryPoint | null>(
          (best, point) => (!best || Math.abs(point.t - hoverT) < Math.abs(best.t - hoverT) ? point : best),
          null,
        );
  const shown = hovered && Math.abs(hovered.t - hoverT!) <= gapMs ? hovered : null;
  const left = shown ? (x(shown.t) / WIDTH) * 100 : 0;
  const lowHigh = (key: MetricKey) => {
    const values = visible.map((point) => point[key]).filter((value): value is number => value !== null);
    return values.length ? { low: Math.min(...values), high: Math.max(...values) } : null;
  };
  const time = (t: number) =>
    new Date(t).toLocaleString(undefined, rangeMs > 86_400_000 ? { weekday: "short", hour: "2-digit", minute: "2-digit" } : { hour: "2-digit", minute: "2-digit" });

  return (
    <div
      className={cn("relative", className)}
      style={{ minHeight: height }}
      onPointerMove={(event) => {
        if (empty) return;
        const box = event.currentTarget.getBoundingClientRect();
        setHoverT(start + ((event.clientX - box.left) / box.width) * rangeMs);
      }}
      onPointerLeave={() => setHoverT(null)}
    >
    <svg
      role="img"
      aria-label={label}
      width="100%"
      height={height}
      viewBox={`0 0 ${WIDTH} ${height}`}
      preserveAspectRatio="none"
      className="absolute inset-0 size-full"
    >
      {empty ? (
        <path d={`M0,${height - 6} L${WIDTH},${height - 6}`} stroke="currentColor" strokeOpacity="0.12" strokeWidth="2" vectorEffect="non-scaling-stroke" />
      ) : (
        paths.map(({ line, runs }) =>
          runs.map((run, index) => (
            <g key={`${line.key}-${index}`}>
              {line.fill ? <path d={`${run.d} L${run.to.toFixed(1)},${height} L${run.from.toFixed(1)},${height} Z`} fill={line.fill} /> : null}
              <path d={run.d} fill="none" stroke={line.stroke} strokeWidth="2.4" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
            </g>
          )),
        )
      )}
    </svg>
      {shown ? (
        <>
          <span aria-hidden className="pointer-events-none absolute inset-y-0 w-px bg-current opacity-25" style={{ left: `${left}%` }} />
          {lines.map((line) =>
            shown[line.key] === null ? null : (
              <span
                key={line.key}
                aria-hidden
                className="pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-surface"
                style={{ left: `${left}%`, top: `${(y(shown[line.key]!) / height) * 100}%`, background: line.stroke }}
              />
            ),
          )}
          <div
            role="status"
            className={cn(
              "pointer-events-none absolute top-0 z-10 flex flex-col gap-0.5 rounded-xl bg-surface px-2.5 py-1.5 text-xs font-bold whitespace-nowrap text-fg shadow-[var(--shadow-float)]",
              left > 60 ? "-translate-x-[calc(100%+10px)]" : "translate-x-2.5",
            )}
            style={{ left: `${left}%` }}
          >
            <span className="text-fg-3">{time(shown.t)}</span>
            {lines.map((line) => {
              const range = lowHigh(line.key);
              return (
                <span key={line.key} className="flex items-center gap-1.5">
                  <span className="size-2 rounded-full" style={{ background: line.stroke }} />
                  {line.label} {formatMetric(line.key, shown[line.key])}
                  {range ? (
                    <span className="font-semibold text-fg-3">
                      · min {formatMetric(line.key, range.low)} · max {formatMetric(line.key, range.high)}
                    </span>
                  ) : null}
                </span>
              );
            })}
          </div>
        </>
      ) : null}
    </div>
  );
}
