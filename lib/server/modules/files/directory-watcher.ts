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
  /** When the pending burst started, so a long copy still refreshes now and then. */
  burstStart: number;
};

/** Bursts (a copy writing many files) collapse into one refresh, sent once they go quiet this long. */
export const WATCH_DEBOUNCE_MS = 250;
/** A burst that never goes quiet still refreshes this often. */
export const WATCH_MAX_WAIT_MS = 2000;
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
    const created: Watched = { watcher, listeners: new Set(), timer: null, burstStart: 0 };
    // Trailing debounce: each event restarts the wait, so a burst whose events arrive
    // spread out (a loaded machine, FSEvents batching) still gives one refresh.
    watcher.on("change", () => {
      const now = Date.now();
      if (created.timer) clearTimeout(created.timer);
      else created.burstStart = now;
      const wait = Math.min(WATCH_DEBOUNCE_MS, created.burstStart + WATCH_MAX_WAIT_MS - now);
      created.timer = setTimeout(() => notify(created), Math.max(0, wait));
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
