import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ root: "", tool: false, known: [] as Record<string, unknown>[], indexed: [] as string[] }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/db/drizzle", () => {
  const known = () => Object.assign(Promise.resolve(state.known), { where: () => ({ limit: async () => [] }) });
  return {
    db: {
      select: () => ({ from: known }),
      insert: () => ({ values: (row: { path: string }) => ({ onConflictDoUpdate: async () => void state.indexed.push(row.path) }) }),
    },
  };
});
vi.mock("@/lib/server/modules/files/path-resolver", () => ({
  resolvePathWithinFilesRoot: async () => ({ absolutePath: path.join(state.root, "Pictures"), relativePath: "Pictures" }),
}));
vi.mock("@/lib/server/storage/data-root", () => ({ resolveStoreStacksRoot: () => state.root }));
vi.mock("@/lib/server/logging/logger", () => ({ logServerAction: vi.fn() }));
vi.mock("@/lib/server/platform/media", () => ({ hasVideoTools: async () => false }));
vi.mock("@/lib/server/platform/image", () => ({ hasHeicTool: async () => state.tool, withImage: vi.fn() }));
vi.mock("@/lib/server/modules/photos/light-videos", () => ({ prepareLightVideos: vi.fn() }));

import { scanLibrary } from "@/lib/server/modules/photos/library";

beforeAll(async () => {
  state.root = await mkdtemp(path.join(os.tmpdir(), "photo-heic-"));
  await mkdir(path.join(state.root, "Pictures"));
  for (const [name, hasThumb] of [["old.heic", false], ["done.heic", true], ["broken.jpg", false]] as const) {
    const file = path.join(state.root, "Pictures", name);
    await writeFile(file, "x");
    const info = await stat(file);
    state.known.push({ id: name, path: `Pictures/${name}`, sizeBytes: info.size, mtime: info.mtime, isVideo: false, width: 1, hasThumb, missingSince: null });
  }
});
afterAll(() => rm(state.root, { recursive: true, force: true }));

it("gives the HEIC photos already in the library their picture once the tool is installed, and tries once", async () => {
  await scanLibrary();
  expect(state.indexed).toEqual([]);

  state.tool = true;
  await scanLibrary();
  expect(state.indexed).toEqual(["Pictures/old.heic"]);

  await scanLibrary();
  expect(state.indexed).toEqual(["Pictures/old.heic"]);
});
