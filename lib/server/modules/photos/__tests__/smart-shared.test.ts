import { getTableName, type Table } from "drizzle-orm";
import { expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ unread: ["new"], embeddings: [{ photoId: "old", clip: [1, 0] }] }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/db/drizzle", () => {
  // A table's rows, whatever the query adds; only the worker's batch is ordered.
  // By name: each copy of the module has its own table objects.
  const query = (table: Table) => {
    const rows = Object.assign(Promise.resolve(getTableName(table) === "photo_embeddings" ? [...state.embeddings] : []), {
      innerJoin: () => rows,
      where: () => rows,
      limit: () => rows,
      orderBy: () => ({ limit: async () => (getTableName(table) === "photos" ? state.unread.splice(0).map((id) => ({ id })) : []) }),
    });
    return rows;
  };
  return {
    db: {
      select: () => ({ from: query }),
      insert: () => ({ values: (row: { photoId: string; clip: number[] }) => ({ onConflictDoUpdate: async () => state.embeddings.push(row) }) }),
      delete: () => ({ where: async () => undefined }),
      update: () => ({ set: () => ({ where: async () => undefined }) }),
    },
  };
});
vi.mock("sharp", () => {
  const image = { rotate: () => image, resize: () => image, jpeg: () => image, toBuffer: async () => Buffer.from("") };
  return { default: () => image };
});
vi.mock("@/lib/server/modules/photos/library", () => ({
  originalPath: async (id: string) => ({ absolute: id }),
  listPhotos: async ({ ids }: { ids: string[] }) => ids.map((id) => ({ id })),
}));
vi.mock("@/lib/server/modules/photos/ml", () => ({ mlState: async () => "ready", encodeText: async () => [1, 0], analyzeImage: async () => ({ clip: [1, 0], faces: [] }) }));
vi.mock("@/lib/server/modules/system/settings-store", () => ({ readSetting: async () => true }));
vi.mock("@/lib/server/logging/logger", () => ({ logServerAction: vi.fn() }));

it("finds a photo read after the first search, by the timer's own copy of the module", async () => {
  const route = await import("@/lib/server/modules/photos/smart");
  vi.resetModules();
  const timer = await import("@/lib/server/modules/photos/smart");
  expect(timer.runWorker).not.toBe(route.runWorker);

  const found = async () => (await route.searchPhotos("beach")).map((photo) => photo.id);
  expect(await found()).toEqual(["old"]);
  await timer.runWorker();
  expect(await found()).toEqual(["old", "new"]);
});
