import { mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const disk = vi.hoisted(() => ({ free: 0 }));

/** Two disks: every rename says so, and the second has `disk.free` bytes left. */
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const fake = {
    ...real,
    rename: vi.fn(async () => {
      throw Object.assign(new Error("EXDEV"), { code: "EXDEV" });
    }),
    statfs: vi.fn(async () => ({ blocks: 1000, bavail: disk.free, bsize: 1 })),
  };
  return { ...fake, default: fake };
});

import { moveEntry } from "@/lib/server/modules/files/move-entry";

describe("moving to another disk", () => {
  let dir = "";
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "homeio-move-"));
    await mkdir(path.join(dir, "trip"));
    await writeFile(path.join(dir, "trip", "a.jpg"), "x".repeat(60));
    await writeFile(path.join(dir, "trip", "b.jpg"), "x".repeat(40));
    await utimes(path.join(dir, "trip", "a.jpg"), new Date("2015-06-01"), new Date("2015-06-01"));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("copies nothing when it would not fit, counting what must stay free", async () => {
    disk.free = 149;
    await expect(moveEntry(path.join(dir, "trip"), path.join(dir, "gone"), { keepFreeBytes: 50 })).rejects.toMatchObject({ code: "ENOSPC" });
    expect(await readdir(dir)).toEqual(["trip"]);
    expect(await readdir(path.join(dir, "trip"))).toHaveLength(2);
  });

  it("moves when it fits, and keeps the dates", async () => {
    disk.free = 150;
    await moveEntry(path.join(dir, "trip"), path.join(dir, "gone"), { keepFreeBytes: 50 });
    expect(await readdir(dir)).toEqual(["gone"]);
    expect((await stat(path.join(dir, "gone", "a.jpg"))).mtime.getUTCFullYear()).toBe(2015);
    expect(await readFile(path.join(dir, "gone", "b.jpg"), "utf8")).toHaveLength(40);
  });
});
