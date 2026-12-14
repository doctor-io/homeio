import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  WATCH_DEBOUNCE_MS,
  watchDirectory,
  watchedDirectoryCount,
} from "@/lib/server/modules/files/directory-watcher";

const settle = () => new Promise((resolve) => setTimeout(resolve, WATCH_DEBOUNCE_MS + 250));
// File events can arrive late on a loaded machine (macOS FSEvents): wait for the first call, then settle.
// macOS starts FSEvents asynchronously: a write in the first moments after watching can be missed.
const armed = () => new Promise((resolve) => setTimeout(resolve, 200));
const firstCall = (fn: ReturnType<typeof vi.fn>) => vi.waitFor(() => expect(fn).toHaveBeenCalled(), { timeout: 3000 });

describe("directory watcher", () => {
  let folder = "";

  beforeEach(async () => {
    folder = await mkdtemp(path.join(os.tmpdir(), "homeio-watch-"));
  });

  afterEach(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  it("collapses a burst of changes into one call", async () => {
    const onChange = vi.fn();
    const stop = watchDirectory(folder, onChange);
    expect(stop).not.toBeNull();
    await armed();

    await Promise.all(["a", "b", "c", "d"].map((name) => writeFile(path.join(folder, name), name)));
    await firstCall(onChange);
    await settle();

    expect(onChange).toHaveBeenCalledTimes(1);
    stop?.();
  });

  // Under load the events of one burst arrive spread out: the window must restart on each one.
  it("collapses a burst that outlasts one debounce window", async () => {
    const onChange = vi.fn();
    const stop = watchDirectory(folder, onChange);
    await armed();

    for (const name of ["a", "b", "c", "d"]) {
      await writeFile(path.join(folder, name), name);
      await new Promise((resolve) => setTimeout(resolve, WATCH_DEBOUNCE_MS / 2.5));
    }
    await firstCall(onChange);
    await settle();

    expect(onChange).toHaveBeenCalledTimes(1);
    stop?.();
  });

  it("shares one watch between viewers and drops it after the last one", async () => {
    const first = vi.fn();
    const second = vi.fn();
    const before = watchedDirectoryCount();
    const stopFirst = watchDirectory(folder, first);
    const stopSecond = watchDirectory(folder, second);
    expect(watchedDirectoryCount()).toBe(before + 1);

    await armed();
    await writeFile(path.join(folder, "x"), "x");
    await firstCall(first);
    await firstCall(second);
    await settle();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);

    stopFirst?.();
    expect(watchedDirectoryCount()).toBe(before + 1);
    stopSecond?.();
    expect(watchedDirectoryCount()).toBe(before);
  });

  it("returns null for a folder that does not exist", () => {
    expect(watchDirectory(path.join(folder, "missing"), vi.fn())).toBeNull();
  });
});
