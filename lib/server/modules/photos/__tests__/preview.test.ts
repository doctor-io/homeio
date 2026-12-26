import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ root: "", indexedAt: new Date(0) }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/db/drizzle", () => {
  const row = () => ({ id: "p1", path: "Pictures/a.webp", takenAt: new Date(0), isVideo: false, indexedAt: state.indexedAt });
  return { db: { select: () => ({ from: () => ({ where: () => ({ limit: async () => [row()] }) }) }) } };
});
vi.mock("@/lib/server/modules/files/path-resolver", () => ({
  resolvePathWithinFilesRoot: async () => ({ absolutePath: path.join(state.root, "a.webp") }),
}));
vi.mock("@/lib/server/storage/data-root", () => ({ resolveStoreStacksRoot: () => state.root }));
vi.mock("@/lib/server/logging/logger", () => ({ logServerAction: vi.fn() }));

import { previewFile } from "@/lib/server/modules/photos/library";

beforeAll(async () => {
  state.root = await mkdtemp(path.join(os.tmpdir(), "photo-preview-"));
});
afterAll(() => rm(state.root, { recursive: true, force: true }));

const savePhoto = (width: number) =>
  sharp({ create: { width, height: 10, channels: 3, background: "red" } }).webp().toFile(path.join(state.root, "a.webp"));
const previewWidth = async () => (await sharp((await previewFile("p1"))!).metadata()).width;

it("keeps a preview until the photo is indexed again, then makes a new one", async () => {
  await savePhoto(40);
  expect(await previewWidth()).toBe(40);

  await savePhoto(60);
  expect(await previewWidth()).toBe(40);

  // The scan saw the edited file.
  state.indexedAt = new Date(Date.now() + 1000);
  expect(await previewWidth()).toBe(60);
});
