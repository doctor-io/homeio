"use client";

import { smoothPath } from "@/lib/client/smooth-path";
import type { MetricsHistoryPoint } from "@/lib/shared/contracts/system";

type MetricKey = Exclude<keyof MetricsHistoryPoint, "t">;

export type ChartLine = {
  key: MetricKey;
  label: string;
  stroke: string;
  /** Only the first line of a chart is filled, as on the canvas. */
  fill?: string;
};

const WIDTH = 600;

/**
 * A history chart the way the canvas draws them: no axes, a soft filled line
 * per metric over the chosen time range, broken where samples are missing.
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

  return (
    <svg
      role="img"
      aria-label={label}
      width="100%"
      height={height}
      viewBox={`0 0 ${WIDTH} ${height}`}
      preserveAspectRatio="none"
      className={className}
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
  );
}
