import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { extract } from "@/lib/server/platform/archive";

afterEach(() => vi.unstubAllEnvs());

it("never leaves unzip waiting for an answer, as it does on a full disk", async () => {
  const bin = await mkdtemp(path.join(os.tmpdir(), "homeio-unzip-stub-"));
  // Like unzip's "disk full? Continue?": waits until its input is closed, then gives up.
  await writeFile(path.join(bin, "unzip"), '#!/bin/sh\n[ "$1" = "-Z1" ] && exit 0\ncat > /dev/null\nexit 50\n');
  await chmod(path.join(bin, "unzip"), 0o755);
  vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
  try {
    await expect(extract("a.zip", bin)).rejects.toMatchObject({ exitCode: 50 });
  } finally {
    await rm(bin, { recursive: true, force: true });
  }
}, 2_000);
