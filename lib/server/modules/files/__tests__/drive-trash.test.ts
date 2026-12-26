import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({ root: "", mountinfo: "", rows: new Map<string, { trashPath: string; originalPath: string; deletedAt: Date }>() }));

vi.mock("@/lib/server/env", () => ({
  serverEnv: {
    get FILES_ROOT() { return env.root; },
    get STORE_APP_DATA_ROOT() { return `${env.root}/AppData`; },
    STORE_STACKS_ROOT: "/var/lib/home-server/Apps",
  },
}));
vi.mock("@/lib/server/platform/storage", () => ({ readMountInfo: vi.fn(async () => env.mountinfo) }));
vi.mock("@/lib/server/modules/files/trash-repository", () => ({
  upsertTrashEntryInDb: vi.fn(async (row) => void env.rows.set(row.trashPath, row)),
  getTrashEntryFromDb: vi.fn(async (key: string) => env.rows.get(key) ?? null),
  listTrashEntriesFromDb: vi.fn(async () => [...env.rows.values()]),
  deleteTrashEntryFromDb: vi.fn(async (key: string) => {
    const row = env.rows.get(key) ?? null;
    env.rows.delete(key);
    return row;
  }),
}));

vi.mock("@/lib/server/modules/files/favorites", () => ({ forgetFavorites: vi.fn(async () => undefined), moveFavorites: vi.fn(async () => undefined) }));
vi.mock("@/lib/server/modules/docker/maintenance-service", () => ({ pruneDockerImages: vi.fn() }));
vi.mock("@/lib/server/platform/docker", () => ({ docker: vi.fn(async () => ({ stdout: "" })) }));

import { getCleanupSummary } from "@/lib/server/modules/files/cleanup-service";
import { listTrashDrives } from "@/lib/server/modules/files/drive-trash";
import { forgetFavorites } from "@/lib/server/modules/files/favorites";
import { listDirectory } from "@/lib/server/modules/files/service";
import {
  deleteFromTrash,
  emptyTrash,
  getTrashSummary,
  moveToTrash,
  restoreFromTrash,
} from "@/lib/server/modules/files/trash-service";

const at = (...parts: string[]) => path.join(env.root, ...parts);
const names = async (folder: string) => (await readdir(folder).catch(() => [] as string[])).sort();
/** One line of /proc/self/mountinfo. */
const mount = (point: string, { dev = "8:17", root = "/", type = "ext4", source = "/dev/sdb1" } = {}) =>
  `40 1 ${dev} ${root} ${point.replaceAll(" ", "\\040")} rw,relatime shared:1 - ${type} ${source} rw\n`;

describe("Trash on other drives", () => {
  beforeEach(async () => {
    env.root = await realpath(await mkdtemp(path.join(os.tmpdir(), "homeio-drive-trash-")));
    env.rows.clear();
    await mkdir(at("HDD", "Movies"), { recursive: true });
    await writeFile(at("HDD", "Movies", "film.mkv"), "film");
    env.mountinfo = mount("/", { dev: "8:1", source: "/dev/sda1" }) + mount(at("HDD"));
  });
  afterEach(() => rm(env.root, { recursive: true, force: true }));

  it("keeps what is deleted from a drive on that drive", async () => {
    const moved = await moveToTrash("HDD/Movies/film.mkv");

    expect(moved).toEqual({ trashPath: "Trash/drive:HDD/film.mkv", originalPath: "HDD/Movies/film.mkv" });
    expect(await readFile(at("HDD", ".homeio-trash", "film.mkv"), "utf8")).toBe("film");
    expect(await names(at(".Trash"))).toEqual([]);
    expect(await getTrashSummary()).toEqual({ itemCount: 1, totalBytes: 4 });
  });

  it("puts it back where it was", async () => {
    const { trashPath } = await moveToTrash("HDD/Movies/film.mkv");

    expect(await restoreFromTrash(trashPath)).toEqual({ restoredPath: "HDD/Movies/film.mkv", sourceTrashPath: trashPath });
    expect(await readFile(at("HDD", "Movies", "film.mkv"), "utf8")).toBe("film");
    expect(env.rows.size).toBe(0);
  });

  it("still uses the main Trash for the system disk", async () => {
    await mkdir(at("Documents"), { recursive: true });
    await writeFile(at("Documents", "a.txt"), "a");

    expect((await moveToTrash("Documents/a.txt")).trashPath).toBe("Trash/a.txt");
    expect(await names(at(".Trash"))).toEqual(["a.txt"]);
  });

  it("restores what an older version moved to the main Trash from a drive", async () => {
    await mkdir(at(".Trash"), { recursive: true });
    await writeFile(at(".Trash", "old.mkv"), "old");
    env.rows.set("Trash/old.mkv", { trashPath: "Trash/old.mkv", originalPath: "HDD/Movies/old.mkv", deletedAt: new Date() });

    expect((await restoreFromTrash("Trash/old.mkv")).restoredPath).toBe("HDD/Movies/old.mkv");
    expect(await readFile(at("HDD", "Movies", "old.mkv"), "utf8")).toBe("old");
  });

  it("tells apart two drives holding the same name", async () => {
    await mkdir(at("Removable", "My USB"), { recursive: true });
    await writeFile(at("Removable", "My USB", "film.mkv"), "usb");
    env.mountinfo += mount(at("Removable", "My USB"), { dev: "8:33", type: "exfat", source: "/dev/sdc1" });

    const first = await moveToTrash("HDD/Movies/film.mkv");
    const second = await moveToTrash("Removable/My USB/film.mkv");
    expect(second.trashPath).toBe("Trash/drive:Removable:My USB/film.mkv");

    await deleteFromTrash(first.trashPath);
    expect(await names(at("HDD", ".homeio-trash"))).toEqual([]);
    expect(await readFile(at("Removable", "My USB", ".homeio-trash", "film.mkv"), "utf8")).toBe("usb");
  });

  it("empties every connected drive, and keeps the record of one that is unplugged", async () => {
    await moveToTrash("HDD/Movies/film.mkv");
    const away = { trashPath: "Trash/drive:Away/x", originalPath: "Away/x", deletedAt: new Date() };
    env.rows.set(away.trashPath, away);

    expect(await emptyTrash()).toEqual({ deletedCount: 1 });
    expect(await names(at("HDD", ".homeio-trash"))).toEqual([]);
    expect([...env.rows.keys()]).toEqual([away.trashPath]);
    expect(forgetFavorites).toHaveBeenLastCalledWith(["HDD/Movies/film.mkv"]);
  });

  it("does not reach the trash folder of an unplugged drive", async () => {
    const { trashPath } = await moveToTrash("HDD/Movies/film.mkv");
    env.mountinfo = "";

    expect(await getTrashSummary()).toEqual({ itemCount: 0, totalBytes: 0 });
    await expect(restoreFromTrash(trashPath)).rejects.toMatchObject({ code: "not_found" });
    await expect(deleteFromTrash(trashPath)).rejects.toMatchObject({ code: "not_found" });
    expect(await names(at("HDD", ".homeio-trash"))).toEqual(["film.mkv"]);
  });

  it("puts an item without a record at the top of its drive, as after a reinstall", async () => {
    const { trashPath } = await moveToTrash("HDD/Movies/film.mkv");
    env.rows.clear();

    expect((await restoreFromTrash(trashPath)).restoredPath).toBe("HDD/film.mkv");
  });

  it("never deletes a whole Trash as if it were one item", async () => {
    await moveToTrash("HDD/Movies/film.mkv");

    for (const whole of ["Trash", "Trash/drive:HDD"]) {
      await expect(deleteFromTrash(whole)).rejects.toMatchObject({ code: "invalid_path" });
      await expect(restoreFromTrash(whole)).rejects.toMatchObject({ code: "invalid_path" });
    }
    expect(await names(at("HDD", ".homeio-trash"))).toEqual(["film.mkv"]);
  });

  it("does not follow a link named like the trash folder", async () => {
    await mkdir(at("Documents"), { recursive: true });
    await writeFile(at("Documents", "keep.txt"), "keep");
    await symlink(at("Documents"), at("HDD", ".homeio-trash"));

    await expect(moveToTrash("HDD/Movies/film.mkv")).rejects.toMatchObject({ code: "symlink_blocked" });
    await emptyTrash();
    expect(await names(at("Documents"))).toContain("keep.txt");
    expect(await names(at("HDD", "Movies"))).toEqual(["film.mkv"]);
  });

  it("finds the drive behind a shared folder", async () => {
    // A share is a bind mount; on the Mac a folder cannot be mounted twice, so the share is the folder seen through its own path.
    env.mountinfo += mount(at(".Shared", "Movies"), { root: "/Movies" });
    const { behindShare } = await import("@/lib/server/modules/files/drive-trash");

    expect(await behindShare(env.root, at(".Shared", "Movies", "film.mkv"), async () => true)).toBe(at("HDD", "Movies", "film.mkv"));
    expect(await behindShare(env.root, at(".Shared", "Movies", "film.mkv"), async () => false)).toBe(at(".Shared", "Movies", "film.mkv"));
    expect(await behindShare(env.root, at("HDD", "Movies", "film.mkv"))).toBe(at("HDD", "Movies", "film.mkv"));
  });

  it("leaves out network shares, Homeio's own storage and its own folders", async () => {
    env.mountinfo =
      mount(env.root) +
      mount(at("HDD")) +
      mount(at(".Network", "nas"), { type: "cifs", source: "//nas/films" }) +
      mount(at("nfs"), { type: "nfs4", source: "nas:/films" }) +
      mount(at(".Shared", "Movies"), { root: "/Movies" }) +
      mount(at("AppData")) +
      mount("/mnt/other");

    expect((await listTrashDrives(env.root)).map((drive) => drive.relativePath)).toEqual(["HDD"]);
  });

  it("lists the Trash of every drive together, folders included", async () => {
    await mkdir(at("Documents"), { recursive: true });
    await writeFile(at("Documents", "a.txt"), "a");
    await moveToTrash("Documents/a.txt");
    await moveToTrash("HDD/Movies");

    const { entries } = await listDirectory({ path: "Trash" });
    expect(entries.map(({ name, path, trashOriginalPath }) => ({ name, path, trashOriginalPath }))).toEqual([
      { name: "Movies", path: "Trash/drive:HDD/Movies", trashOriginalPath: "HDD/Movies" },
      { name: "a.txt", path: "Trash/a.txt", trashOriginalPath: "Documents/a.txt" },
    ]);
    const inside = await listDirectory({ path: "Trash/drive:HDD/Movies" });
    expect(inside.entries.map((entry) => entry.path)).toEqual(["Trash/drive:HDD/Movies/film.mkv"]);
    expect((await listDirectory({ path: "HDD" })).entries).toEqual([]);
  });

  it("does not name deleted files among the biggest ones", async () => {
    await moveToTrash("HDD/Movies/film.mkv");

    const summary = await getCleanupSummary();
    expect(summary.biggest).toEqual([]);
    expect(summary.trash).toEqual({ count: 1, bytes: 4 });
  });

  it("refuses a folder a drive is mounted in, which Linux would move along with the drive", async () => {
    await mkdir(at("Box", "Drive"), { recursive: true });
    await writeFile(at("Box", "Drive", "keep.txt"), "keep");
    env.mountinfo += mount(at("Box", "Drive"), { type: "cifs", source: "//nas/films" });

    await expect(moveToTrash("Box")).rejects.toMatchObject({ code: "operation_conflict", statusCode: 409 });
    expect(await readFile(at("Box", "Drive", "keep.txt"), "utf8")).toBe("keep");
  });

  it("never empties a drive an older version moved into the Trash with its folder", async () => {
    await mkdir(at(".Trash", "Box", "Drive"), { recursive: true });
    await writeFile(at(".Trash", "Box", "Drive", "keep.txt"), "keep");
    await writeFile(at(".Trash", "other.txt"), "x");
    env.mountinfo += mount(at(".Trash", "Box", "Drive"));

    await expect(deleteFromTrash("Trash/Box")).rejects.toMatchObject({ code: "operation_conflict" });
    await expect(emptyTrash()).rejects.toMatchObject({ code: "operation_conflict" });
    expect(await readFile(at(".Trash", "Box", "Drive", "keep.txt"), "utf8")).toBe("keep");
    expect(await names(at(".Trash"))).toEqual(["Box"]);
  });

  it("loses nothing when files of the same name are deleted, then put back, at the same time", async () => {
    const texts = ["1", "2", "3", "4", "5", "6"];
    for (const text of texts) {
      await mkdir(at("HDD", text));
      await writeFile(at("HDD", text, "same.txt"), text);
    }
    const read = (folder: string) => names(folder).then((files) => Promise.all(files.map((file) => readFile(path.join(folder, file), "utf8"))));

    const moved = await Promise.all(texts.map((text) => moveToTrash(`HDD/${text}/same.txt`)));
    expect((await read(at("HDD", ".homeio-trash"))).sort()).toEqual(texts);
    expect(env.rows.size).toBe(6);

    await mkdir(at("HDD", "one"));
    for (const row of env.rows.values()) row.originalPath = "HDD/one/same.txt";
    await Promise.all(moved.map(({ trashPath }) => restoreFromTrash(trashPath)));
    expect((await read(at("HDD", "one"))).sort()).toEqual(texts);
  });
});
