/**
 * Snap and split, from the "Snap" and "Split" boards: drag a window to a screen
 * edge or onto a cell of the snap bar and it takes that part of the screen; two
 * windows on the two halves share a divider that resizes both.
 *
 * The geometry is pure. The store is a tiny external store rather than shell
 * state because every window reads it and the drag updates it on every pointer
 * move; a context would re-render the whole desktop at that rate.
 */

import { useSyncExternalStore } from "react";

export type SnapLayout = "halves" | "thirds" | "two-thirds" | "quarters";
export type SnapZone = { layout: SnapLayout; index: number };
export type Rect = { x: number; y: number; w: number; h: number };

/** Column weights and row count per layout; cells run left to right, then top to bottom. */
export const SNAP_LAYOUTS: Record<SnapLayout, { columns: number[]; rows: number }> = {
  halves: { columns: [1, 1], rows: 1 },
  thirds: { columns: [1, 1, 1], rows: 1 },
  "two-thirds": { columns: [2, 1], rows: 1 },
  quarters: { columns: [1, 1], rows: 2 },
};

export const SNAP_LAYOUT_ORDER: SnapLayout[] = ["halves", "thirds", "two-thirds", "quarters"];

export function zoneCount(layout: SnapLayout) {
  const { columns, rows } = SNAP_LAYOUTS[layout];
  return columns.length * rows;
}

/** Floating taskbar: 60px island + 12px gap below and above. */
export const TASKBAR_CLEARANCE = 84;

/** The screen above the taskbar. */
export function workArea() {
  return { width: window.innerWidth, height: window.innerHeight - TASKBAR_CLEARANCE };
}

/** Same gap as a floating window keeps from the screen edges. */
export const SNAP_GAP = 12;
const MIN_SPLIT = 0.25;

/**
 * The rectangle a zone covers in the work area (the screen above the taskbar).
 * `ratio` is the split divider: the share of the width the left half gets.
 */
export function zoneRect(zone: SnapZone, area: { width: number; height: number }, ratio = 0.5): Rect {
  const { columns, rows } = SNAP_LAYOUTS[zone.layout];
  const innerW = area.width - SNAP_GAP * 2 - SNAP_GAP * (columns.length - 1);
  const innerH = area.height - SNAP_GAP - SNAP_GAP * (rows - 1);
  const weights = zone.layout === "halves" ? [ratio, 1 - ratio] : columns;
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const column = zone.index % columns.length;
  const row = Math.floor(zone.index / columns.length);

  let x = SNAP_GAP;
  for (let index = 0; index < column; index += 1) x += (innerW * weights[index]) / total + SNAP_GAP;
  const h = innerH / rows;
  return { x, y: SNAP_GAP + row * (h + SNAP_GAP), w: (innerW * weights[column]) / total, h };
}

/** Pointer at the left or right screen edge: that half. */
export function edgeZone(clientX: number, width: number): SnapZone | null {
  if (clientX <= SNAP_GAP) return { layout: "halves", index: 0 };
  if (clientX >= width - SNAP_GAP) return { layout: "halves", index: 1 };
  return null;
}

export function clampRatio(ratio: number) {
  return Math.min(1 - MIN_SPLIT, Math.max(MIN_SPLIT, ratio));
}

export const sameZone = (a: SnapZone | null | undefined, b: SnapZone | null | undefined) =>
  Boolean(a && b && a.layout === b.layout && a.index === b.index);

export type SnapState = {
  /** Which zone each snapped window holds. */
  snapped: Record<string, SnapZone>;
  /** The split divider between the two halves. */
  ratio: number;
  /** A title bar being dragged, and the zone it would land in. */
  drag: { id: string; title: string; target: SnapZone | null } | null;
  /** The divider is being dragged: windows follow it without easing. */
  resizing: boolean;
};

let state: SnapState = { snapped: {}, ratio: 0.5, drag: null, resizing: false };
const listeners = new Set<() => void>();

function set(next: SnapState) {
  state = next;
  for (const listener of listeners) listener();
}

export const snapStore = {
  get: () => state,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  dragStart(id: string, title: string) {
    set({ ...state, drag: { id, title, target: null } });
  },
  dragOver(target: SnapZone | null) {
    if (!state.drag || sameZone(state.drag.target, target) || (!target && !state.drag.target)) return;
    set({ ...state, drag: { ...state.drag, target } });
  },
  /** The drag ended; returns the zone the window landed in, if any. */
  dragEnd(): SnapZone | null {
    const drag = state.drag;
    if (!drag) return null;
    const snapped = { ...state.snapped };
    delete snapped[drag.id];
    if (drag.target) {
      // A zone holds one window: whoever had it floats again.
      for (const [id, zone] of Object.entries(snapped)) if (sameZone(zone, drag.target)) delete snapped[id];
      snapped[drag.id] = drag.target;
    }
    set({ ...state, snapped, drag: null });
    return drag.target;
  },
  release(id: string) {
    if (!state.snapped[id]) return;
    const snapped = { ...state.snapped };
    delete snapped[id];
    // The divider belongs to a pair; a new pair starts even.
    set({ ...state, snapped, ratio: 0.5 });
  },
  setRatio(ratio: number) {
    set({ ...state, ratio: clampRatio(ratio) });
  },
  setResizing(resizing: boolean) {
    if (state.resizing !== resizing) set({ ...state, resizing });
  },
  reset() {
    set({ snapped: {}, ratio: 0.5, drag: null, resizing: false });
  },
};

export function useSnapState() {
  return useSyncExternalStore(snapStore.subscribe, snapStore.get, snapStore.get);
}

/** The two windows sharing the halves, when both are there. */
export function splitPair(snapped: Record<string, SnapZone>, visible: (id: string) => boolean) {
  const left = Object.entries(snapped).find(([id, zone]) => zone.layout === "halves" && zone.index === 0 && visible(id));
  const right = Object.entries(snapped).find(([id, zone]) => zone.layout === "halves" && zone.index === 1 && visible(id));
  return left && right ? { left: left[0], right: right[0] } : null;
}
