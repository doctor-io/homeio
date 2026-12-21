import { mkdtemp, rm, statfs } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readDiskRoom } from "@/lib/server/modules/files/disk-room";

describe("readDiskRoom", () => {
  let dataRoot = "";

  beforeEach(async () => {
    dataRoot = await mkdtemp(path.join(os.tmpdir(), "homeio-disk-room-"));
  });
  afterEach(() => rm(dataRoot, { recursive: true, force: true }));

  it("gives the room of the data disk for a folder on it", async () => {
    const stats = await statfs(dataRoot);
    const room = await readDiskRoom(dataRoot, dataRoot);

    expect(room?.onDataDisk).toBe(true);
    // Other processes write meanwhile, so the same order of size is enough.
    expect(Math.abs(room!.freeBytes! - stats.bavail * stats.bsize)).toBeLessThan(1024 ** 3);
  });

  it("tells a folder where another disk is mounted from the data disk", async () => {
    // /dev is its own filesystem on Linux and macOS, like a drive mounted at /DATA/sdc1.
    expect((await readDiskRoom("/dev", dataRoot))?.onDataDisk).toBe(false);
  });

  it("gives nothing when the folder can't be read, so the upload is not blocked", async () => {
    expect(await readDiskRoom(path.join(dataRoot, "missing"), dataRoot)).toBeUndefined();
  });
});
