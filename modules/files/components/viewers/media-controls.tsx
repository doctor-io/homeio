"use client";

import { cn } from "@/lib/utils";

/** 75 → "1:15", 3725 → "1:02:05". */
export function formatTime(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const whole = Math.floor(seconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const rest = (whole % 60).toString().padStart(2, "0");
  return hours > 0 ? `${hours}:${minutes.toString().padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}

/**
 * The position bar of the players: a native range input (keyboard and screen
 * readers come with it) drawn as the canvas's track, fill and white knob.
 */
export function Scrubber({
  label,
  value,
  max,
  buffered = 0,
  tone,
  onSeek,
}: {
  label: string;
  value: number;
  max: number;
  buffered?: number;
  /** "light" on the dark video bar, "accent" on the music page. */
  tone: "light" | "accent";
  onSeek: (value: number) => void;
}) {
  const safeMax = max > 0 ? max : 1;
  const played = Math.min(value / safeMax, 1) * 100;
  const loaded = Math.min(buffered / safeMax, 1) * 100;
  return (
    <span className="group relative flex h-4 min-w-0 flex-1 items-center">
      <span className={cn("absolute inset-x-0 h-1.5 rounded-full", tone === "light" ? "bg-white/25" : "bg-surface-3")} />
      {loaded > 0 ? (
        <span
          className={cn("absolute left-0 h-1.5 rounded-full", tone === "light" ? "bg-white/40" : "bg-fg-3/30")}
          style={{ width: `${loaded}%` }}
        />
      ) : null}
      <span
        className={cn("absolute left-0 h-1.5 rounded-full", tone === "light" ? "bg-white" : "bg-accent-fill")}
        style={{ width: `${played}%` }}
      />
      <span
        aria-hidden="true"
        className="absolute size-3.5 -translate-x-1/2 rounded-full bg-white shadow-[0_1px_4px_rgba(0,0,0,0.3)] transition-transform group-hover:scale-110"
        style={{ left: `${played}%` }}
      />
      <input
        type="range"
        aria-label={label}
        aria-valuetext={`${formatTime(value)} of ${formatTime(max)}`}
        min={0}
        max={safeMax}
        step={0.1}
        value={Math.min(value, safeMax)}
        disabled={max <= 0}
        onChange={(event) => onSeek(Number(event.target.value))}
        className="absolute inset-0 w-full cursor-pointer opacity-0 disabled:cursor-default"
      />
    </span>
  );
}
