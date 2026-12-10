/**
 * The Files selection, the way a desktop file manager has it: a set of
 * selected items, an anchor that Shift ranges start from, and a focus that the
 * arrow keys move. Items are keyed by path, so two files with the same name in
 * search or Starred results are never confused.
 *
 * Every function takes the entries in display order and returns a new
 * selection; nothing here touches the DOM.
 */
export type Selection = {
  selected: ReadonlySet<string>;
  /** Where a Shift range starts. */
  anchor: string | null;
  /** The item the keyboard is on. */
  focus: string | null;
};

export const EMPTY_SELECTION: Selection = { selected: new Set(), anchor: null, focus: null };

export type ClickModifiers = { toggle?: boolean; range?: boolean };

function rangeBetween(order: readonly string[], from: string | null, to: string): string[] {
  const end = order.indexOf(to);
  const start = from === null ? -1 : order.indexOf(from);
  if (end === -1) return [];
  if (start === -1) return [to];
  const [low, high] = start <= end ? [start, end] : [end, start];
  return order.slice(low, high + 1);
}

/**
 * A click on an item. Plain: only that item. Ctrl/Cmd (`toggle`): add or
 * remove it. Shift (`range`): everything from the anchor to it; with Ctrl/Cmd
 * as well, that range is added to what was already selected.
 */
export function clickItem(
  selection: Selection,
  key: string,
  order: readonly string[],
  { toggle = false, range = false }: ClickModifiers = {},
): Selection {
  if (range) {
    const span = rangeBetween(order, selection.anchor ?? selection.focus, key);
    const selected = new Set(toggle ? selection.selected : []);
    for (const item of span) selected.add(item);
    return { selected, anchor: selection.anchor ?? key, focus: key };
  }

  if (toggle) {
    const selected = new Set(selection.selected);
    if (selected.has(key)) selected.delete(key);
    else selected.add(key);
    return { selected, anchor: key, focus: key };
  }

  return { selected: new Set([key]), anchor: key, focus: key };
}

/**
 * A right-click: an item that is already part of the selection keeps the
 * whole selection (the menu then acts on all of it); any other item becomes
 * the only selected one, as on every desktop.
 */
export function contextClickItem(selection: Selection, key: string): Selection {
  if (selection.selected.has(key)) return { ...selection, focus: key };
  return { selected: new Set([key]), anchor: key, focus: key };
}

/**
 * Arrow keys. `step` is how far one press moves: 1 in a list, or the number of
 * columns for up and down in a grid. Shift extends from the anchor.
 */
export function moveFocus(
  selection: Selection,
  order: readonly string[],
  step: number,
  { range = false }: { range?: boolean } = {},
): Selection {
  if (order.length === 0) return selection;
  const current = selection.focus === null ? -1 : order.indexOf(selection.focus);
  const next =
    current === -1
      ? step > 0
        ? 0
        : order.length - 1
      : Math.max(0, Math.min(order.length - 1, current + step));
  const key = order[next];

  if (range) {
    const anchor = selection.anchor ?? selection.focus ?? key;
    return { selected: new Set(rangeBetween(order, anchor, key)), anchor, focus: key };
  }
  return { selected: new Set([key]), anchor: key, focus: key };
}

export function selectAll(order: readonly string[]): Selection {
  return {
    selected: new Set(order),
    anchor: order[0] ?? null,
    focus: order[order.length - 1] ?? null,
  };
}

/**
 * A rubber-band drag. `base` is the selection when the drag started; with
 * Ctrl/Cmd or Shift held the band adds to it, otherwise it replaces it.
 */
export function marqueeSelect(
  base: Selection,
  inside: readonly string[],
  { additive = false }: { additive?: boolean } = {},
): Selection {
  const selected = new Set(additive ? base.selected : []);
  for (const key of inside) selected.add(key);
  const last = inside[inside.length - 1] ?? base.focus;
  return { selected, anchor: inside[0] ?? base.anchor, focus: last ?? null };
}

/** Keeps only items still on screen, after a refresh or a live update. */
export function pruneSelection(selection: Selection, order: readonly string[]): Selection {
  const present = new Set(order);
  let changed = false;
  const selected = new Set<string>();
  for (const key of selection.selected) {
    if (present.has(key)) selected.add(key);
    else changed = true;
  }
  const anchor = selection.anchor && present.has(selection.anchor) ? selection.anchor : null;
  const focus = selection.focus && present.has(selection.focus) ? selection.focus : null;
  if (!changed && anchor === selection.anchor && focus === selection.focus) return selection;
  return { selected, anchor, focus };
}

/** The selected items in display order, which is the order actions run in. */
export function selectedInOrder(selection: Selection, order: readonly string[]): string[] {
  return order.filter((key) => selection.selected.has(key));
}

/** Columns in a CSS grid, measured from the first row's item positions. */
export function columnsInGrid(itemTops: readonly number[]): number {
  if (itemTops.length === 0) return 1;
  const firstTop = itemTops[0];
  let columns = 0;
  for (const top of itemTops) {
    if (Math.abs(top - firstTop) > 2) break;
    columns += 1;
  }
  return Math.max(1, columns);
}

export type Rect = { left: number; top: number; right: number; bottom: number };

export function rectsIntersect(a: Rect, b: Rect) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}
