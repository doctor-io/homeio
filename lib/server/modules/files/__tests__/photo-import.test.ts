import { mkdtemp, mkdir, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const root = vi.hoisted(() => ({ dir: "" }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/modules/files/path-resolver", () => ({
  resolvePathWithinFilesRoot: async ({ inputPath }: { inputPath: string }) => ({ absolutePath: path.join(root.dir, inputPath) }),
}));

import { getPhotoImportStatus, startPhotoImport } from "@/lib/server/modules/files/photo-import";

async function put(relative: string, content: string, year: number) {
  const file = path.join(root.dir, relative);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
  const when = new Date(`${year}-06-01T12:00:00Z`);
  await utimes(file, when, when);
}

beforeEach(async () => {
  root.dir = await mkdtemp(path.join(tmpdir(), "photo-import-"));
});
afterEach(async () => {
  await rm(root.dir, { recursive: true, force: true });
});

describe("photo import", () => {
  it("copies only new photos from DCIM into Pictures/<year>", async () => {
    await put("Removable/CARD/DCIM/100/IMG_1.JPG", "one", 2026);
    await put("Removable/CARD/DCIM/100/IMG_2.MOV", "two", 2026);
    await put("Removable/CARD/DCIM/100/notes.txt", "not a photo", 2026);
    await put("Removable/CARD/DCIM/.thumbs/IMG_1.JPG", "hidden", 2026);
    await put("Pictures/2026/IMG_1.JPG", "one", 2026);
    // Same name, other photo: both are kept.
    await put("Removable/CARD/DCIM/101/IMG_3.JPG", "new three", 2025);
    await put("Pictures/2025/IMG_3.JPG", "old", 2025);

    const before = await getPhotoImportStatus("Removable/CARD");
    expect(before).toMatchObject({ state: "idle", found: 2, target: "Pictures" });

    await startPhotoImport("Removable/CARD");
    await vi.waitFor(async () => expect((await getPhotoImportStatus("Removable/CARD")).state).toBe("done"));

    expect((await readdir(path.join(root.dir, "Pictures/2026"))).sort()).toEqual(["IMG_1.JPG", "IMG_2.MOV"]);
    expect((await readdir(path.join(root.dir, "Pictures/2025"))).sort()).toEqual(["IMG_3 (2).JPG", "IMG_3.JPG"]);
    expect(await getPhotoImportStatus("Removable/CARD")).toMatchObject({ found: 0, copied: 2 });
  });
});
