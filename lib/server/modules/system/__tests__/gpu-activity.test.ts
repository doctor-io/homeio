import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readGpuBusyPercent } from "@/lib/server/modules/system/gpu-activity";

describe("gpu activity", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "homeio-drm-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function card(name: string, busy?: string) {
    await mkdir(path.join(root, name, "device"), { recursive: true });
    if (busy !== undefined) await writeFile(path.join(root, name, "device", "gpu_busy_percent"), busy);
  }

  it("reads the busy percent the driver reports", async () => {
    await card("card1", "37\n");
    expect(await readGpuBusyPercent(root)).toBe(37);
  });

  it("takes the busiest of several cards and ignores connectors", async () => {
    await card("card0", "12\n");
    await card("card1", "64\n");
    await card("card1-HDMI-A-1", "99\n");
    expect(await readGpuBusyPercent(root)).toBe(64);
  });

  it("is null when no card reports utilisation", async () => {
    await card("card0");
    expect(await readGpuBusyPercent(root)).toBeNull();
  });

  it("is null when the DRM directory is missing", async () => {
    expect(await readGpuBusyPercent(path.join(root, "missing"))).toBeNull();
  });

  it("ignores unreadable values and clamps out-of-range ones", async () => {
    await card("card0", "garbage");
    await card("card1", "140");
    expect(await readGpuBusyPercent(root)).toBe(100);
  });
});
