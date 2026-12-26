"use client";

import { HomeioIcon } from "@/components/icons/homeio-icon";
import type { HomeioIconName } from "@/components/icons/icon-assets";
import { cn } from "@/lib/utils";
import { WindowHeaderSlotsContext } from "@/components/ui/window-leading-slot";
import { WindowCrashBoundary } from "@/modules/shell/components/window-crash-boundary";
import {
  TASKBAR_CLEARANCE,
  edgeZone,
  snapStore,
  useSnapState,
  workArea,
  zoneRect,
  type SnapLayout,
  type SnapZone,
} from "@/modules/shell/window-manager/snap";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export type WindowState = "open" | "closing" | "minimized";

type WindowProps = {
  /** Which window this is, for snapping. */
  id: string;
  title: string;
  /** Second, quieter part of the title (a path, an app name). */
  subtitle?: string;
  icon: HomeioIconName;
  children: React.ReactNode;
  state: WindowState;
  isFocused: boolean;
  zIndex: number;
  onFocus: () => void;
  onClose: () => void;
  onMinimize: () => void;
  /** The close animation finished; the shell can unmount the window. */
  onClosed: () => void;
  defaultWidth?: number;
  defaultHeight?: number;
  /**
   * The app draws its own panels on the window glass (a sidebar beside a
   * content panel), so the frame adds no inset panel of its own.
   */
  bare?: boolean;
};

export { TASKBAR_CLEARANCE } from "@/modules/shell/window-manager/snap";
const SCREEN_GAP = 12;

/** Below this width there is no room for a window to float; it fills the screen. */
const COMPACT_VIEWPORT_WIDTH = 640;

/** Never shrink a window past the point where its own chrome stops working. */
const MIN_WINDOW_WIDTH = 420;
const MIN_WINDOW_HEIGHT = 320;

type Rect = { x: number; y: number; w: number; h: number };

/** The snap bar cell or screen edge under the pointer while a title bar is dragged. */
function snapTargetAt(clientX: number, clientY: number): SnapZone | null {
  const cell = document.elementFromPoint(clientX, clientY)?.closest<HTMLElement>("[data-snap-zone]");
  if (cell?.dataset.snapZone) {
    const [layout, index] = cell.dataset.snapZone.split(":");
    return { layout: layout as SnapLayout, index: Number(index) };
  }
  return edgeZone(clientX, window.innerWidth);
}
type Edge = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

const EDGES: { edge: Edge; className: string }[] = [
  { edge: "n", className: "inset-x-4 top-0 h-1.5 cursor-ns-resize" },
  { edge: "s", className: "inset-x-4 bottom-0 h-1.5 cursor-ns-resize" },
  { edge: "e", className: "inset-y-4 right-0 w-1.5 cursor-ew-resize" },
  { edge: "w", className: "inset-y-4 left-0 w-1.5 cursor-ew-resize" },
  { edge: "nw", className: "top-0 left-0 size-4 cursor-nwse-resize" },
  { edge: "se", className: "right-0 bottom-0 size-4 cursor-nwse-resize" },
  { edge: "ne", className: "top-0 right-0 size-4 cursor-nesw-resize" },
  { edge: "sw", className: "bottom-0 left-0 size-4 cursor-nesw-resize" },
];


/**
 * Sizes are requests, clamped to what the display can show: a window that
 * asked for 1100px on a 900px screen used to sit half off the edge. Only ever
 * shrinks, so a window the user resized down stays where they put it.
 */
function fitToWorkArea(rect: Rect): Rect {
  const area = workArea();
  const w = Math.max(MIN_WINDOW_WIDTH, Math.min(rect.w, area.width - SCREEN_GAP * 2));
  const h = Math.max(MIN_WINDOW_HEIGHT, Math.min(rect.h, area.height - SCREEN_GAP * 2));
  return {
    w,
    h,
    x: Math.min(Math.max(SCREEN_GAP, rect.x), Math.max(SCREEN_GAP, area.width - w - SCREEN_GAP)),
    y: Math.min(Math.max(SCREEN_GAP, rect.y), Math.max(SCREEN_GAP, area.height - h - SCREEN_GAP)),
  };
}

function centred(width: number, height: number): Rect {
  const area = workArea();
  return fitToWorkArea({
    w: width,
    h: height,
    x: (area.width - width) / 2,
    y: (area.height - height) / 2,
  });
}

function resizeRect(start: Rect, edge: Edge, dx: number, dy: number): Rect {
  let { x, y, w, h } = start;
  if (edge.includes("e")) w = Math.max(MIN_WINDOW_WIDTH, start.w + dx);
  if (edge.includes("s")) h = Math.max(MIN_WINDOW_HEIGHT, start.h + dy);
  if (edge.includes("w")) {
    w = Math.max(MIN_WINDOW_WIDTH, start.w - dx);
    x = start.x + (start.w - w);
  }
  if (edge.includes("n")) {
    h = Math.max(MIN_WINDOW_HEIGHT, start.h - dy);
    y = Math.max(0, start.y + (start.h - h));
  }
  return { x, y, w, h };
}

const CONTROL =
  "flex size-[34px] items-center justify-center rounded-full bg-window-control text-fg transition-colors hover:bg-pressed focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40";

export function Window({
  id,
  title,
  subtitle,
  icon,
  children,
  state,
  isFocused,
  zIndex,
  onFocus,
  onClose,
  onMinimize,
  onClosed,
  defaultWidth = 900,
  defaultHeight = 600,
  bare = false,
}: WindowProps) {
  const [rect, setRect] = useState<Rect | null>(null);
  const [isMaximized, setIsMaximized] = useState(false);
  const [isCompact, setIsCompact] = useState(false);
  const [isInteracting, setIsInteracting] = useState(false);
  const [leadingSlot, setLeadingSlot] = useState<HTMLElement | null>(null);
  const [centerSlot, setCenterSlot] = useState<HTMLElement | null>(null);
  const headerSlots = useMemo(() => ({ leading: leadingSlot, center: centerSlot }), [leadingSlot, centerSlot]);
  const snap = useSnapState();
  const zone = snap.snapped[id];
  const gesture = useRef<{
    kind: "move" | Edge;
    startX: number;
    startY: number;
    startRect: Rect;
  } | null>(null);
  // Restoring from the taskbar transitions back instead of replaying the
  // opening animation, so it reads as the same window coming back.
  const [previousState, setPreviousState] = useState(state);
  const [restored, setRestored] = useState(false);
  if (state !== previousState) {
    setPreviousState(state);
    setRestored(state === "open" && previousState === "minimized");
  }

  useEffect(() => {
    function fit() {
      setIsCompact(window.innerWidth < COMPACT_VIEWPORT_WIDTH);
      setRect((previous) => (previous ? fitToWorkArea(previous) : centred(defaultWidth, defaultHeight)));
    }
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [defaultWidth, defaultHeight]);

  const fills = isMaximized || isCompact;
  const snapped = zone && !fills ? zoneRect(zone, workArea(), snap.ratio) : null;

  const startGesture = useCallback(
    (kind: "move" | Edge, event: React.PointerEvent<HTMLElement>) => {
      if (event.button !== 0 || !rect || fills) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      let startRect = rect;
      if (snapped) {
        // Dragging a snapped window out takes it back to its floating size,
        // under the pointer at the same share of the title bar.
        const share = (event.clientX - snapped.x) / snapped.w;
        startRect = { ...rect, x: event.clientX - rect.w * share, y: snapped.y };
        setRect(startRect);
        snapStore.release(id);
      }
      gesture.current = { kind, startX: event.clientX, startY: event.clientY, startRect };
      if (kind === "move") snapStore.dragStart(id, title);
      setIsInteracting(true);
      onFocus();
    },
    [fills, id, onFocus, rect, snapped, title],
  );

  const moveGesture = useCallback((event: React.PointerEvent<HTMLElement>) => {
    const active = gesture.current;
    if (!active) return;
    const dx = event.clientX - active.startX;
    const dy = event.clientY - active.startY;
    if (active.kind === "move") {
      const area = workArea();
      setRect({
        ...active.startRect,
        // Keep enough of the title bar on screen to grab it again.
        x: Math.min(Math.max(active.startRect.x + dx, 80 - active.startRect.w), area.width - 80),
        y: Math.min(Math.max(active.startRect.y + dy, 0), area.height - 52),
      });
      snapStore.dragOver(snapTargetAt(event.clientX, event.clientY));
    } else {
      setRect(resizeRect(active.startRect, active.kind, dx, dy));
    }
  }, []);

  const endGesture = useCallback((event: React.PointerEvent<HTMLElement>) => {
    if (!gesture.current) return;
    event.currentTarget.releasePointerCapture(event.pointerId);
    // The floating rect stays as it was dropped, so the window gets that size back when it leaves the zone.
    if (gesture.current.kind === "move") {
      const landed = snapStore.dragEnd();
      if (landed) setRect(gesture.current.startRect);
    }
    gesture.current = null;
    setIsInteracting(false);
  }, []);

  const placement: React.CSSProperties = fills
    ? {
        top: isCompact ? 0 : SCREEN_GAP,
        left: isCompact ? 0 : SCREEN_GAP,
        right: isCompact ? 0 : SCREEN_GAP,
        bottom: TASKBAR_CLEARANCE,
      }
    : snapped
      ? { left: snapped.x, top: snapped.y, width: snapped.w, height: snapped.h }
      : rect
      ? { left: rect.x, top: rect.y, width: rect.w, height: rect.h }
      : { visibility: "hidden" };

  return (
    <section
      role="dialog"
      aria-label={title}
      aria-hidden={state === "minimized" || undefined}
      data-state={state}
      data-window-id={id}
      data-restored={restored || undefined}
      data-focused={isFocused || undefined}
      className={cn(
        "homeio-window absolute flex flex-col overflow-hidden border border-window-edge bg-window-glass text-fg",
        "backdrop-blur-[36px] backdrop-saturate-[1.8]",
        isCompact ? "rounded-none" : "rounded-[28px]",
        isFocused ? "shadow-[var(--shadow-window)]" : "shadow-[var(--shadow-float)]",
        !isInteracting && !snap.resizing && "transition-[left,top,width,height,box-shadow] duration-200 ease-[var(--ease-open)]",
      )}
      // Dragged, it rides above the snap preview (200) and under the snap bar (210), as on the canvas.
      style={{ ...placement, zIndex: snap.drag?.id === id ? 205 : zIndex }}
      onPointerDownCapture={onFocus}
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget && state === "closing") onClosed();
      }}
    >
      <header
        className={cn(
          "group/bar flex h-[52px] shrink-0 touch-none items-center gap-2.5 pr-2.5 pl-[18px] select-none",
          fills ? "cursor-default" : isInteracting ? "cursor-grabbing" : "cursor-grab",
        )}
        onPointerDown={(event) => {
          if ((event.target as HTMLElement).closest("button")) return;
          startGesture("move", event);
        }}
        onPointerMove={moveGesture}
        onPointerUp={endGesture}
        onPointerCancel={endGesture}
        onDoubleClick={(event) => {
          if ((event.target as HTMLElement).closest("button") || isCompact) return;
          setIsMaximized((value) => !value);
        }}
      >
        <span ref={setLeadingSlot} className="peer contents" />
        <span className="flex peer-[:not(:empty)]:hidden">
          <HomeioIcon name={icon} size={24} />
        </span>
        <h2 className="truncate text-[15px] font-bold group-has-[[data-covers-title]]/bar:sr-only">{title}</h2>
        {subtitle ? (
          <span className="truncate text-sm font-semibold text-fg-2">{subtitle}</span>
        ) : null}
        <span ref={setCenterSlot} className="flex min-w-0 flex-1 justify-center" />
        <button type="button" aria-label="Minimize" className={CONTROL} onClick={onMinimize}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden>
            <path d="M6 12h12" />
          </svg>
        </button>
        {!isCompact ? (
          <button
            type="button"
            aria-label={isMaximized ? "Restore" : "Maximize"}
            className={CONTROL}
            onClick={() => setIsMaximized((value) => !value)}
          >
            {isMaximized ? (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinejoin="round" aria-hidden>
                <rect x="4" y="8" width="12" height="12" rx="3" />
                <path d="M8 8V6.5A2.5 2.5 0 0 1 10.5 4H17.5A2.5 2.5 0 0 1 20 6.5V13.5A2.5 2.5 0 0 1 17.5 16H16" />
              </svg>
            ) : (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinejoin="round" aria-hidden>
                <rect x="5" y="5" width="14" height="14" rx="3" />
              </svg>
            )}
          </button>
        ) : null}
        <button type="button" aria-label="Close" className={CONTROL} onClick={onClose}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden>
            <path d="M7 7l10 10M17 7L7 17" />
          </svg>
        </button>
      </header>

      <div
        data-window-body
        className={cn(
          "relative min-h-0 flex-1 overflow-hidden",
          bare ? "" : isCompact ? "bg-bg" : "mx-3 mb-3 rounded-[22px] bg-bg",
        )}
      >
        <WindowHeaderSlotsContext.Provider value={headerSlots}>
          <WindowCrashBoundary title={title} subtitle={subtitle} icon={icon} bare={bare}>
            {children}
          </WindowCrashBoundary>
        </WindowHeaderSlotsContext.Provider>
      </div>

      {!fills && !snapped
        ? EDGES.map(({ edge, className }) => (
            <span
              key={edge}
              aria-hidden
              className={cn("absolute touch-none", className)}
              onPointerDown={(event) => startGesture(edge, event)}
              onPointerMove={moveGesture}
              onPointerUp={endGesture}
              onPointerCancel={endGesture}
            />
          ))
        : null}
    </section>
  );
}
