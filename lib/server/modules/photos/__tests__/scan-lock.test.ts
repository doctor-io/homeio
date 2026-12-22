import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ root: "", scans: 0 }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/db/drizzle", () => {
  const rows = Object.assign(Promise.resolve([]), { where: () => Object.assign(Promise.resolve([{ photos: 0, videos: 0, favorites: 0 }]), { limit: async () => [] }) });
  return { db: { select: () => ({ from: () => rows }) } };
});
vi.mock("@/lib/server/modules/files/path-resolver", () => ({
  resolvePathWithinFilesRoot: async () => {
    state.scans += 1;
    await new Promise((resolve) => setTimeout(resolve, 20));
    return { absolutePath: path.join(state.root, "Pictures"), relativePath: "Pictures" };
  },
}));
vi.mock("@/lib/server/storage/data-root", () => ({ resolveStoreStacksRoot: () => state.root }));
vi.mock("@/lib/server/logging/logger", () => ({ logServerAction: vi.fn() }));
vi.mock("@/lib/server/platform/media", () => ({ hasVideoTools: async () => false }));
vi.mock("@/lib/server/modules/photos/light-videos", () => ({ prepareLightVideos: vi.fn() }));

beforeAll(async () => {
  state.root = await mkdtemp(path.join(os.tmpdir(), "photo-scan-"));
  await mkdir(path.join(state.root, "Pictures"));
});
afterAll(() => rm(state.root, { recursive: true, force: true }));

it("scans once at a time, and says so, from another copy of the module, as the timer and the routes are", async () => {
  const timer = await import("@/lib/server/modules/photos/library");
  vi.resetModules();
  const route = await import("@/lib/server/modules/photos/library");
  expect(route.scanLibrary).not.toBe(timer.scanLibrary);

  const scan = timer.scanLibrary();
  expect((await route.libraryStatus()).scanning).toBe(true);
  await Promise.all([scan, route.scanLibrary()]);
  expect(state.scans).toBe(1);

  // Opening Photos just after the timer's scan does not start another.
  route.scanIfStale();
  expect((await route.libraryStatus()).scanning).toBe(false);
  expect((await route.libraryStatus()).lastScanAt).not.toBeNull();
});
