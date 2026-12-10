"use client";

import { rectsIntersect, type Rect } from "@/modules/files/lib/selection";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";

/** Below this distance a press is a click on the background, not a drag. */
const DRAG_THRESHOLD = 4;
/** How close to the top or bottom edge the pointer must be to scroll. */
const SCROLL_EDGE = 36;

type MarqueeOptions = {
  enabled: boolean;
  /** A drag started; `additive` when Ctrl/Cmd or Shift is held. */
  onStart: (additive: boolean) => void;
  /** The entries the band covers, in document order. */
  onChange: (paths: string[], additive: boolean) => void;
  /** A press and release on empty space, without dragging. */
  onBackgroundClick: (additive: boolean) => void;
};

/**
 * Rubber-band selection over a scrolling container whose items carry
 * `data-entry-path`. Returns the pointer handler for the container and the band
 * to draw, in the container's own coordinates (scroll included).
 */
export function useMarquee<T extends HTMLElement>({
  enabled,
  onStart,
  onChange,
  onBackgroundClick,
}: MarqueeOptions) {
  const containerRef = useRef<T>(null);
  const [band, setBand] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  const drag = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    lastClientX: number;
    lastClientY: number;
    additive: boolean;
    active: boolean;
  } | null>(null);
  const frame = useRef<number | null>(null);
  const callbacks = useRef({ onStart, onChange, onBackgroundClick });
  useLayoutEffect(() => {
    callbacks.current = { onStart, onChange, onBackgroundClick };
  });

  const toContent = useCallback((clientX: number, clientY: number) => {
    const node = containerRef.current!;
    const box = node.getBoundingClientRect();
    return {
      x: clientX - box.left + node.scrollLeft,
      y: clientY - box.top + node.scrollTop,
    };
  }, []);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<T>) => {
      if (!enabled || event.button !== 0) return;
      const target = event.target as HTMLElement;
      // Presses on an item, a control or a field keep their own behaviour.
      // Only matches inside the area count: the window around it is a dialog.
      const owner = target.closest(
        "[data-entry-path], button, a, input, textarea, [role=dialog]",
      );
      if (owner && event.currentTarget.contains(owner)) return;
      const start = toContent(event.clientX, event.clientY);
      drag.current = {
        pointerId: event.pointerId,
        startX: start.x,
        startY: start.y,
        lastClientX: event.clientX,
        lastClientY: event.clientY,
        additive: event.ctrlKey || event.metaKey || event.shiftKey,
        active: false,
      };
    },
    [enabled, toContent],
  );

  useEffect(() => {
    function tick() {
      const node = containerRef.current;
      const active = drag.current;
      if (!node || !active) return;

      const box = node.getBoundingClientRect();
      // Keep scrolling while the pointer rests near an edge.
      if (active.lastClientY < box.top + SCROLL_EDGE) node.scrollTop -= 12;
      else if (active.lastClientY > box.bottom - SCROLL_EDGE)
        node.scrollTop += 12;

      const current = toContent(active.lastClientX, active.lastClientY);
      const left = Math.min(active.startX, current.x);
      const top = Math.min(active.startY, current.y);
      const next = {
        left,
        top,
        width: Math.abs(current.x - active.startX),
        height: Math.abs(current.y - active.startY),
      };
      setBand(next);

      const bandOnScreen: Rect = {
        left: box.left + left - node.scrollLeft,
        top: box.top + top - node.scrollTop,
        right: box.left + left - node.scrollLeft + next.width,
        bottom: box.top + top - node.scrollTop + next.height,
      };
      const inside: string[] = [];
      node
        .querySelectorAll<HTMLElement>("[data-entry-path]")
        .forEach((item) => {
          if (rectsIntersect(bandOnScreen, item.getBoundingClientRect())) {
            inside.push(item.dataset.entryPath!);
          }
        });
      callbacks.current.onChange(inside, active.additive);
      frame.current = window.requestAnimationFrame(tick);
    }

    function onMove(event: PointerEvent) {
      const active = drag.current;
      if (!active || event.pointerId !== active.pointerId) return;
      active.lastClientX = event.clientX;
      active.lastClientY = event.clientY;
      if (!active.active) {
        const current = toContent(event.clientX, event.clientY);
        if (
          Math.hypot(current.x - active.startX, current.y - active.startY) <
          DRAG_THRESHOLD
        )
          return;
        active.active = true;
        callbacks.current.onStart(active.additive);
        frame.current = window.requestAnimationFrame(tick);
      }
      event.preventDefault();
    }

    function onUp(event: PointerEvent) {
      const active = drag.current;
      if (!active || event.pointerId !== active.pointerId) return;
      if (frame.current !== null) window.cancelAnimationFrame(frame.current);
      frame.current = null;
      if (!active.active) callbacks.current.onBackgroundClick(active.additive);
      drag.current = null;
      setBand(null);
    }

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      if (frame.current !== null) window.cancelAnimationFrame(frame.current);
    };
  }, [toContent]);

  return { containerRef, onPointerDown, band };
}
