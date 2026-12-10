import "server-only";

import { watch, type FSWatcher } from "node:fs";

/**
 * Watches the folders open in Files windows so their listings refresh when
 * something else changes them: an app writing to its folder, a Samba client,
 * another window. One `fs.watch` per folder however many viewers it has,
 * dropped when the last one leaves.
 */

type Listener = () => void;

type Watched = {
  watcher: FSWatcher;
  listeners: Set<Listener>;
  timer: ReturnType<typeof setTimeout> | null;
};

/** Bursts (a copy writing many files) collapse into one refresh. */
export const WATCH_DEBOUNCE_MS = 250;
/** inotify watches are a per-user kernel budget shared with the whole box. */
export const MAX_WATCHED_DIRECTORIES = 256;

const watched = new Map<string, Watched>();

function notify(entry: Watched) {
  entry.timer = null;
  for (const listener of entry.listeners) {
    try {
      listener();
    } catch {
      // A broken viewer must not stop the others.
    }
  }
}

function release(absolutePath: string, entry: Watched) {
  if (entry.timer) clearTimeout(entry.timer);
  entry.watcher.close();
  watched.delete(absolutePath);
}

/**
 * Calls `onChange` (debounced) when the folder's direct children change.
 * Returns the unsubscribe function, or null when the folder can't be watched
 * (gone, not a folder, or the watch budget is spent): viewers then keep the
 * listing they have and refresh on their own actions.
 */
export function watchDirectory(absolutePath: string, onChange: Listener): (() => void) | null {
  let entry = watched.get(absolutePath);

  if (!entry) {
    if (watched.size >= MAX_WATCHED_DIRECTORIES) return null;
    let watcher: FSWatcher;
    try {
      watcher = watch(absolutePath, { persistent: false });
    } catch {
      return null;
    }
    const created: Watched = { watcher, listeners: new Set(), timer: null };
    watcher.on("change", () => {
      if (created.timer) return;
      created.timer = setTimeout(() => notify(created), WATCH_DEBOUNCE_MS);
    });
    // The folder was removed or unmounted: tell viewers once, then stop.
    watcher.on("error", () => {
      notify(created);
      release(absolutePath, created);
    });
    watched.set(absolutePath, created);
    entry = created;
  }

  const current = entry;
  current.listeners.add(onChange);
  return () => {
    current.listeners.delete(onChange);
    if (current.listeners.size === 0 && watched.get(absolutePath) === current) {
      release(absolutePath, current);
    }
  };
}

/** For tests and diagnostics. */
export function watchedDirectoryCount() {
  return watched.size;
}
