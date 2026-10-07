"use client";

import { cn } from "@/lib/utils";
import {
  SNAP_GAP,
  SNAP_LAYOUTS,
  SNAP_LAYOUT_ORDER,
  TASKBAR_CLEARANCE,
  sameZone,
  snapStore,
  splitPair,
  useSnapState,
  workArea,
  zoneCount,
  zoneRect,
} from "@/modules/shell/window-manager/snap";
import { useRef } from "react";

// The snap bar and drop preview from the "Snap" board, and the divider from
// the "Split" board. Sits above the windows, below the taskbar.

export function SnapLayer({ isVisible }: { isVisible: (id: string) => boolean }) {
  const snap = useSnapState();
  const dividerDrag = useRef<number | null>(null);
  const pair = splitPair(snap.snapped, isVisible);
  const target = snap.drag?.target ?? null;
  const area = typeof window === "undefined" ? null : workArea();

  return (
    <>
      {target && area ? (
        <div
          aria-hidden
          className="pointer-events-none absolute z-[200] flex items-end justify-center rounded-[28px] border-2 border-accent-fill/75 bg-accent-fill/16 pb-[120px] backdrop-blur-[6px] transition-[left,top,width,height] duration-150 ease-[var(--ease-open)]"
          style={(() => {
            const rect = zoneRect(target, area, snap.ratio);
            return { left: rect.x, top: rect.y, width: rect.w, height: rect.h };
          })()}
        >
          <span className="flex h-10 items-center rounded-full bg-accent-fill px-[18px] text-sm font-extrabold text-white shadow-[0_8px_20px_rgba(26,102,224,0.4)]">
            Release to snap {snap.drag?.title} here
          </span>
        </div>
      ) : null}

      {snap.drag ? (
        <div
          role="group"
          aria-label="Snap layouts"
          className="animate-homeio-in absolute top-4 left-1/2 z-[210] flex -translate-x-1/2 items-center gap-2.5 rounded-[22px] bg-surface px-3 py-2.5 shadow-[var(--shadow-window)]"
        >
          <span className="px-1 text-xs font-extrabold text-fg-2">Snap</span>
          {SNAP_LAYOUT_ORDER.map((layout) => {
            const { columns, rows } = SNAP_LAYOUTS[layout];
            const active = target?.layout === layout;
            return (
              <span
                key={layout}
                className={cn(
                  "grid h-12 w-[74px] gap-[3px] rounded-[10px] border-2 p-1",
                  active ? "border-accent-fill" : "border-line",
                )}
                style={{
                  gridTemplateColumns: columns.map((weight) => `${weight}fr`).join(" "),
                  gridTemplateRows: `repeat(${rows}, 1fr)`,
                }}
              >
                {Array.from({ length: zoneCount(layout) }, (_, index) => (
                  <span
                    key={index}
                    data-snap-zone={`${layout}:${index}`}
                    className={cn(
                      "rounded-[5px]",
                      sameZone(target, { layout, index }) ? "bg-accent-fill" : "bg-surface-3",
                    )}
                  />
                ))}
              </span>
            );
          })}
        </div>
      ) : null}

      {pair && area && !snap.drag ? (
        <span
          role="separator"
          aria-orientation="vertical"
          aria-label="Drag to resize both windows"
          aria-valuenow={Math.round(snap.ratio * 100)}
          tabIndex={0}
          className="absolute z-[200] h-16 w-1.5 cursor-ew-resize touch-none rounded-full bg-white/85 shadow-[0_2px_8px_rgba(0,0,0,0.25)] after:absolute after:-inset-x-2 after:inset-y-0"
          style={{
            left: zoneRect({ layout: "halves", index: 0 }, area, snap.ratio).x +
              zoneRect({ layout: "halves", index: 0 }, area, snap.ratio).w + SNAP_GAP / 2 - 3,
            top: (window.innerHeight - TASKBAR_CLEARANCE) / 2 - 32,
          }}
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId);
            dividerDrag.current = event.pointerId;
            snapStore.setResizing(true);
          }}
          onPointerMove={(event) => {
            if (dividerDrag.current !== event.pointerId) return;
            const inner = area.width - SNAP_GAP * 3;
            snapStore.setRatio((event.clientX - SNAP_GAP * 1.5) / inner);
          }}
          onPointerUp={() => {
            dividerDrag.current = null;
            snapStore.setResizing(false);
          }}
          onPointerCancel={() => {
            dividerDrag.current = null;
            snapStore.setResizing(false);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowLeft") snapStore.setRatio(snap.ratio - 0.02);
            if (event.key === "ArrowRight") snapStore.setRatio(snap.ratio + 0.02);
          }}
        />
      ) : null}
    </>
  );
}
