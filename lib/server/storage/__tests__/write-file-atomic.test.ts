import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeFileAtomic } from "@/lib/server/storage/write-file-atomic";

describe("writeFileAtomic", () => {
  let dir = "";
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "homeio-atomic-"));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("replaces the text and keeps the file's mode", async () => {
    const file = path.join(dir, ".env");
    await writeFile(file, "SECRET=1");
    await chmod(file, 0o600);
    await writeFileAtomic(file, "SECRET=2");
    expect(await readFile(file, "utf8")).toBe("SECRET=2");
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(await readdir(dir)).toEqual([".env"]);
  });

  it("follows a symlink rather than replacing it", async () => {
    await writeFile(path.join(dir, "real"), "old");
    await symlink(path.join(dir, "real"), path.join(dir, "link"));
    await writeFileAtomic(path.join(dir, "link"), "new");
    expect(await readFile(path.join(dir, "real"), "utf8")).toBe("new");
    expect((await readdir(dir)).sort()).toEqual(["link", "real"]);
  });

  it("leaves nothing behind when it fails", async () => {
    // A folder in the way: the last step, the rename, is the one that fails.
    await mkdir(path.join(dir, "taken", "full"), { recursive: true });
    await expect(writeFileAtomic(path.join(dir, "taken"), "x")).rejects.toThrow();
    expect(await readdir(dir)).toEqual(["taken"]);
  });
});
