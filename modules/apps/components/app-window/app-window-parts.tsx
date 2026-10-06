"use client";

import { cn } from "@/lib/utils";
import type { AppLogLine } from "@/modules/apps/components/app-window/app-window-hooks";
import { useEffect, useRef } from "react";

export const CARD = "rounded-[22px] bg-surface shadow-[var(--shadow-hairline)]";

export function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "kB", "MB", "GB", "TB"];
  const index = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1000)));
  const value = bytes / 1000 ** index;
  return `${value >= 100 || index === 0 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
}

/** A smooth line through the points, as drawn on the canvas (monotone, lightly softened). */
function curvePath(values: number[], width: number, height: number) {
  if (values.length < 2) return null;
  const max = Math.max(...values, 1e-9);
  const ys = values.map((value) => height - 4 - (value / max) * (height - 10));
  const soft = ys.map((y, index) => (index === 0 || index === ys.length - 1 ? y : ys[index - 1]! * 0.25 + y * 0.5 + ys[index + 1]! * 0.25));
  const step = width / (soft.length - 1);
  const points = soft.map((y, index) => [index * step, y] as const);
  const slopes: number[] = [];
  for (let index = 0; index < points.length - 1; index += 1) slopes.push((points[index + 1]![1] - points[index]![1]) / step);
  const tangents = points.map((_, index) =>
    index === 0 ? slopes[0]! : index === points.length - 1 ? slopes[slopes.length - 1]! : slopes[index - 1]! * slopes[index]! <= 0 ? 0 : (slopes[index - 1]! + slopes[index]!) / 2,
  );
  let path = `M0,${points[0]![1].toFixed(1)}`;
  for (let index = 0; index < points.length - 1; index += 1) {
    const [x0, y0] = points[index]!;
    const [x1, y1] = points[index + 1]!;
    const h = step / 3;
    path += ` C${(x0 + h).toFixed(1)},${(y0 + tangents[index]! * h).toFixed(1)} ${(x1 - h).toFixed(1)},${(y1 - tangents[index + 1]! * h).toFixed(1)} ${x1.toFixed(1)},${y1.toFixed(1)}`;
  }
  return path;
}

/** "CPU 0.4%" with its line, from the app overview. */
export function SparkCard({
  label,
  value,
  values,
  tone,
}: {
  label: string;
  value: string;
  values: number[];
  tone: "accent" | "violet" | "green";
}) {
  const line = curvePath(values, 300, 48);
  const stroke = tone === "accent" ? "#1A66E0" : tone === "violet" ? "#8B5CF6" : "#16A34A";
  const fill = tone === "accent" ? "rgba(26,102,224,0.14)" : tone === "violet" ? "rgba(139,92,246,0.14)" : "rgba(22,163,74,0.14)";
  return (
    <article aria-label={label} className={cn(CARD, "flex min-w-0 flex-col gap-0.5 px-4 pt-3.5 pb-2.5")}>
      <span className="text-[13px] font-bold text-fg-2">{label}</span>
      <span className="truncate text-2xl font-extrabold tracking-[-0.02em] tabular-nums">{value}</span>
      <svg width="100%" height="48" viewBox="0 0 300 48" preserveAspectRatio="none" aria-hidden>
        {line ? (
          <>
            <path d={`${line} L300,48 L0,48 Z`} fill={fill} />
            <path d={line} fill="none" stroke={stroke} strokeWidth="2.2" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
          </>
        ) : (
          <path d="M0,40 L300,40" stroke="currentColor" strokeOpacity="0.12" strokeWidth="2" vectorEffect="non-scaling-stroke" />
        )}
      </svg>
    </article>
  );
}

/** A row of the Access or Storage card: tinted glyph, what, how, and a value on the right. */
export function InfoRow({
  tint,
  glyph,
  title,
  hint,
  value,
}: {
  tint: string;
  glyph: string;
  title: string;
  hint: string;
  value?: string;
}) {
  return (
    <div className="flex min-h-[46px] items-center gap-3 border-t border-line py-1.5">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-[10px] text-white" style={{ background: tint }}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d={glyph} />
        </svg>
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[14.5px] font-bold">{title}</span>
        <span className="truncate text-[12.5px] font-semibold text-fg-2">{hint}</span>
      </span>
      {value ? <span className="shrink-0 text-[13px] font-bold whitespace-nowrap text-fg-2">{value}</span> : null}
    </div>
  );
}

export const GLYPHS = {
  home: "M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z",
  cloud: "M7 18h10a4 4 0 0 0 .6-7.96A6 6 0 0 0 6.1 11.6 3.3 3.3 0 0 0 7 18z",
  globe: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M3 12h18M12 3c3 3.5 3 14.5 0 18",
  disk: "M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6",
  restart: "M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5",
  stop: "M7 7h10v10H7z",
  play: "M8 5v14l11-7z",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  copy: "M9 9h11v11H9zM5 15H4V4h11v1",
};

/** The dark log panel: live lines, newest at the bottom, following unless you scroll up. */
export function LogPanel({
  lines,
  state,
  error,
  className,
  actions,
}: {
  lines: AppLogLine[];
  state: "connecting" | "live" | "ended" | "error";
  error: string | null;
  className?: string;
  actions?: React.ReactNode;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const followRef = useRef(true);

  useEffect(() => {
    const element = scrollRef.current;
    if (element && followRef.current) element.scrollTop = element.scrollHeight;
  }, [lines]);

  return (
    <section
      aria-label="Logs"
      className={cn("flex min-h-0 flex-col gap-2 overflow-hidden rounded-[22px] bg-[#15161B] px-4 py-3.5", className)}
    >
      <span className="flex items-center justify-between gap-2 text-[15px] font-extrabold text-[#F2F3F5]">
        Logs
        <span className="flex items-center gap-2.5">
          <span className="flex h-[26px] items-center rounded-full bg-white/10 px-2.5 text-xs font-bold text-[#D8DBE0]">
            {state === "live" ? "Live" : state === "connecting" ? "Connecting…" : state === "ended" ? "Stopped" : "Offline"}
          </span>
          {actions}
        </span>
      </span>
      <div
        ref={scrollRef}
        onScroll={(event) => {
          const element = event.currentTarget;
          followRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
        }}
        className="min-h-0 flex-1 overflow-y-auto"
      >
        {lines.length === 0 ? (
          <p className="font-mono text-xs leading-[1.75] text-[#8A909C]">
            {error ?? (state === "connecting" ? "Waiting for the first lines…" : "Nothing written yet.")}
          </p>
        ) : (
          <pre className="m-0 font-mono text-xs leading-[1.75] whitespace-pre-wrap text-[#C9CDD4]">
            {lines.map((line) => (
              <span key={line.id} className={cn("block", line.stream === "stderr" && "text-[#FF8A8A]")}>
                {line.time ? <span className="text-[#8A909C]">{line.time}  </span> : null}
                {line.message}
              </span>
            ))}
          </pre>
        )}
        {error && lines.length > 0 ? <p className="mt-1 font-mono text-xs text-[#FF8A8A]">{error}</p> : null}
      </div>
    </section>
  );
}
