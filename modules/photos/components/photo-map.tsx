"use client";

import { MapPin } from "@/components/icons/platform-icons";
import { cn } from "@/lib/utils";
import { WORLD_HEIGHT, WORLD_LAND, WORLD_WIDTH } from "@/modules/photos/components/world-land";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type PointerEvent, type WheelEvent } from "react";

// Board CPho_map. The world is drawn here from Natural Earth (public domain):
// no map tiles are fetched, so nothing tells another server where you were.
// Photos are grouped into bubbles by screen distance; a bubble shows its
// newest photo, its place and how many. Clicking one hands its photos back.

type Point = { id: string; lat: number; lon: number; place: string | null };

const MAX_SCALE = 64;
const CELL = 64;

const project = (lat: number, lon: number) => ({ x: ((lon + 180) / 360) * WORLD_WIDTH, y: ((90 - lat) / 180) * WORLD_HEIGHT });

async function loadPoints(): Promise<Point[]> {
  const response = await fetch("/api/v1/photos/map", { cache: "no-store" });
  const body = (await response.json().catch(() => ({}))) as { data?: Point[]; error?: string };
  if (!response.ok) throw new Error(body.error ?? "The map could not be read.");
  return body.data ?? [];
}

export function PhotoMap({ onPick }: { onPick: (ids: string[], label: string) => void }) {
  const points = useQuery({ queryKey: ["photos", "map"], queryFn: loadPoints });
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 800, h: 500 });
  const [view, setView] = useState({ scale: 1, x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number; vx: number; vy: number; moved: boolean } | null>(null);

  useEffect(() => {
    const node = box.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => entry && setSize({ w: entry.contentRect.width, h: entry.contentRect.height }));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  // Fit the world, then the photos, the first time they arrive.
  const fitted = useRef(false);
  useEffect(() => {
    if (fitted.current || !points.data || size.w < 10) return;
    fitted.current = true;
    const base = Math.min(size.w / WORLD_WIDTH, size.h / WORLD_HEIGHT);
    if (!points.data.length) return setView({ scale: base, x: (size.w - WORLD_WIDTH * base) / 2, y: (size.h - WORLD_HEIGHT * base) / 2 });
    const xs = points.data.map((p) => project(p.lat, p.lon));
    const minX = Math.min(...xs.map((p) => p.x)), maxX = Math.max(...xs.map((p) => p.x));
    const minY = Math.min(...xs.map((p) => p.y)), maxY = Math.max(...xs.map((p) => p.y));
    const pad = 60;
    const scale = Math.min(MAX_SCALE / 4, Math.max(base, Math.min((size.w - pad * 2) / Math.max(maxX - minX, 1), (size.h - pad * 2) / Math.max(maxY - minY, 1))));
    setView({ scale, x: size.w / 2 - ((minX + maxX) / 2) * scale, y: size.h / 2 - ((minY + maxY) / 2) * scale });
  }, [points.data, size]);

  const zoomAt = (factor: number, cx: number, cy: number) =>
    setView((v) => {
      const base = Math.min(size.w / WORLD_WIDTH, size.h / WORLD_HEIGHT);
      const scale = Math.min(Math.max(v.scale * factor, base), MAX_SCALE);
      const k = scale / v.scale;
      return { scale, x: cx - (cx - v.x) * k, y: cy - (cy - v.y) * k };
    });

  const clusters = useMemo(() => {
    const groups = new Map<string, { x: number; y: number; ids: string[]; places: Map<string, number> }>();
    for (const p of points.data ?? []) {
      const w = project(p.lat, p.lon);
      const sx = w.x * view.scale + view.x;
      const sy = w.y * view.scale + view.y;
      if (sx < -CELL || sy < -CELL || sx > size.w + CELL || sy > size.h + CELL) continue;
      const key = `${Math.floor(sx / CELL)}:${Math.floor(sy / CELL)}`;
      let g = groups.get(key);
      if (!g) groups.set(key, (g = { x: sx, y: sy, ids: [], places: new Map() }));
      g.ids.push(p.id);
      if (p.place) g.places.set(p.place.split(",")[0]!, (g.places.get(p.place.split(",")[0]!) ?? 0) + 1);
    }
    return [...groups.values()].map((g) => ({ ...g, label: [...g.places.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null }));
  }, [points.data, view, size]);

  const onWheel = (event: WheelEvent) => {
    const rect = box.current!.getBoundingClientRect();
    zoomAt(event.deltaY < 0 ? 1.25 : 0.8, event.clientX - rect.left, event.clientY - rect.top);
  };
  const onDown = (event: PointerEvent) => {
    drag.current = { x: event.clientX, y: event.clientY, vx: view.x, vy: view.y, moved: false };
    (event.target as Element).setPointerCapture?.(event.pointerId);
  };
  const onMove = (event: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = event.clientX - d.x, dy = event.clientY - d.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true;
    setView((v) => ({ ...v, x: d.vx + dx, y: d.vy + dy }));
  };

  const roundButton = "flex size-11 items-center justify-center rounded-full bg-surface text-fg shadow-[var(--shadow-hairline)] hover:bg-hover";
  return (
    <div
      ref={box}
      className="relative h-full min-h-[320px] cursor-grab touch-none overflow-hidden rounded-t-[24px] bg-[var(--map-sea,#D8E6F5)] active:cursor-grabbing dark:bg-[#1B2433]"
      onWheel={onWheel}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={() => (drag.current = null)}
      aria-label="Map of where your photos were taken"
      role="application"
    >
      <svg width={size.w} height={size.h} aria-hidden="true" className="absolute inset-0">
        <g transform={`translate(${view.x} ${view.y}) scale(${view.scale})`}>
          <path d={WORLD_LAND} className="fill-[#F3EEE4] dark:fill-[#2B3445]" stroke="currentColor" strokeOpacity={0.12} strokeWidth={0.6 / view.scale} />
        </g>
      </svg>
      {clusters.map((c) => (
        <button
          key={`${c.ids[0]}-${c.ids.length}`}
          type="button"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => (c.ids.length > 1 && view.scale < MAX_SCALE / 2 && c.places.size > 1 ? zoomAt(2.5, c.x, c.y) : onPick(c.ids, c.label ?? "Photos here"))}
          aria-label={`${c.label ?? "Photos"}, ${c.ids.length} ${c.ids.length === 1 ? "photo" : "photos"}`}
          className={cn("absolute flex -translate-x-1/2 -translate-y-1/2 items-center gap-1.5 rounded-full bg-surface py-1 pr-2.5 pl-1 text-[13px] font-extrabold whitespace-nowrap shadow-[0_6px_18px_rgba(17,19,24,0.18)] hover:scale-105")}
          style={{ left: c.x, top: c.y }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- the newest photo's thumbnail. */}
          <img src={`/api/v1/photos/${c.ids[0]}/thumb`} alt="" className="size-[34px] rounded-full object-cover" />
          {c.label ? `${c.label} · ` : ""}
          {c.ids.length.toLocaleString()}
        </button>
      ))}
      <div className="absolute top-[18px] right-[18px] flex flex-col gap-1.5">
        <button type="button" aria-label="Zoom in" className={roundButton} onPointerDown={(e) => e.stopPropagation()} onClick={() => zoomAt(1.6, size.w / 2, size.h / 2)}>
          +
        </button>
        <button type="button" aria-label="Zoom out" className={roundButton} onPointerDown={(e) => e.stopPropagation()} onClick={() => zoomAt(0.625, size.w / 2, size.h / 2)}>
          −
        </button>
      </div>
      {points.data && points.data.length === 0 ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-center">
          <MapPin className="size-10 text-fg-2" />
          <span className="text-lg font-extrabold">No photos with a place yet</span>
          <span className="max-w-[360px] text-[14px] font-semibold text-fg-2">Photos taken with location on show up here, at the place they were taken.</span>
        </div>
      ) : null}
      <span className="absolute bottom-3.5 left-[18px] text-[12px] font-bold text-fg-2">Map drawn on this server · Natural Earth · place names GeoNames (CC BY 4.0)</span>
    </div>
  );
}
