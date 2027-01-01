import { createHash, randomUUID } from "node:crypto";
import { link, mkdtemp, mkdir, readFile, readdir, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HA_CHUNK_BYTES, ReplicationBudget } from "../resource-budget";
import { stageVerifiedFile, verifyStagedFile } from "../verified-file";

let root: string;
let directory: string;
let budget: ReplicationBudget;
const content = Buffer.alloc(HA_CHUNK_BYTES * 2 + 19, 42);
const digest = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "homeio-ha-file-"));
  directory = join(root, "stage");
  await mkdir(directory, { mode: 0o700 });
  budget = new ReplicationBudget(128 * 1024 * 1024);
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

function stage(expected = { id: randomUUID(), bytes: content.length, sha256: digest(content) },
  readChunk = vi.fn(async (offset: number, bytes: number, _signal: AbortSignal) => content.subarray(offset, offset + bytes)),
  signal = new AbortController().signal,
) {
  return budget.run(signal, async () => {}, gate =>
    stageVerifiedFile({ directory, expected, gate, readChunk, signal }));
}

function verify(expected: { id: string; bytes: number; sha256: string }, signal = new AbortController().signal) {
  return budget.run(signal, async () => {}, gate =>
    verifyStagedFile({ directory, expected, gate, signal }));
}

describe("verified HA staging file", () => {
  it("revalidates a completed object on restart and refuses same-size tampering", async () => {
    const expected = { id: randomUUID(), bytes: content.length, sha256: digest(content) };
    await stage(expected);
    budget = new ReplicationBudget();
    await expect(verify(expected)).resolves.toEqual(expected);
    const location = join(directory, "file-" + expected.id);
    await writeFile(location, Buffer.alloc(content.length, 43));
    await expect(verify(expected)).rejects.toMatchObject({ code: "conflict" });
    expect(await readdir(directory)).toEqual(["file-" + expected.id]);
  });

  it("rejects linked, missing or symlink objects without repair or deletion", async () => {
    const expected = { id: randomUUID(), bytes: content.length, sha256: digest(content) };
    const location = join(directory, "file-" + expected.id);
    await expect(verify(expected)).rejects.toMatchObject({ code: "ENOENT" });
    await stage(expected);
    const other = join(root, "other");
    await link(location, other);
    await expect(verify(expected)).rejects.toMatchObject({ code: "conflict" });
    await rm(location);
    await symlink(other, location);
    await expect(verify(expected)).rejects.toMatchObject({ code: "ELOOP" });
    expect(await readFile(other)).toEqual(content);
  });

  it("does not publish to a staging directory replaced during transfer", async () => {
    const old = join(root, "old");
    const reader = vi.fn(async (offset: number, bytes: number) => {
      if (offset === 0) {
        await rename(directory, old);
        await mkdir(directory, { mode: 0o700 });
      }
      return content.subarray(offset, offset + bytes);
    });
    await expect(stage(undefined, reader)).rejects.toMatchObject({ code: "conflict" });
    expect(await readdir(directory)).toEqual([]);
    expect(await readdir(old)).toEqual([]);
  });

  it("streams bounded exact chunks, commits only verified bytes and keeps private mode", async () => {
    const expected = { id: randomUUID(), bytes: content.length, sha256: digest(content) };
    const reader = vi.fn(async (offset: number, bytes: number) => content.subarray(offset, offset + bytes));
    await expect(stage(expected, reader)).resolves.toEqual(expected);
    expect(reader.mock.calls.map(call => call.slice(0, 2))).toEqual([
      [0, HA_CHUNK_BYTES], [HA_CHUNK_BYTES, HA_CHUNK_BYTES], [2 * HA_CHUNK_BYTES, 19],
    ]);
    const file = join(directory, "file-" + expected.id);
    expect(await readFile(file)).toEqual(content);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(await readdir(directory)).toEqual(["file-" + expected.id]);
  });

  it("rejects corruption, short chunks and cancellation without exposing partial files", async () => {
    await expect(stage({ id: randomUUID(), bytes: content.length, sha256: "0".repeat(64) })).rejects.toMatchObject({ code: "conflict" });
    await expect(stage(undefined, vi.fn(async () => Buffer.alloc(1)))).rejects.toMatchObject({ code: "conflict" });
    const controller = new AbortController();
    const reader = vi.fn(async () => { controller.abort(); return Buffer.alloc(HA_CHUNK_BYTES); });
    await expect(stage(undefined, reader, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(await readdir(directory)).toEqual([]);
  });

  it("never overwrites existing data or follows a symlink destination", async () => {
    const expected = { id: randomUUID(), bytes: content.length, sha256: digest(content) };
    const existing = join(directory, "file-" + expected.id);
    const sentinel = join(root, "sentinel");
    await writeFile(sentinel, "keep");
    await symlink(sentinel, existing);
    await expect(stage(expected)).rejects.toMatchObject({ code: "EEXIST" });
    expect(await readFile(sentinel, "utf8")).toBe("keep");
    expect(await readdir(directory)).toEqual(["file-" + expected.id]);
  });

  it("rejects symlink staging roots and supports verified empty files", async () => {
    const original = directory;
    directory = join(root, "alias");
    await symlink(original, directory);
    await expect(stage()).rejects.toMatchObject({ code: "unsafe-path" });
    directory = original;
    const empty = { id: randomUUID(), bytes: 0, sha256: digest(Buffer.alloc(0)) };
    const reader = vi.fn(async () => Buffer.alloc(0));
    await expect(stage(empty, reader)).resolves.toEqual(empty);
    expect(reader).not.toHaveBeenCalled();
    expect((await stat(join(directory, "file-" + empty.id))).size).toBe(0);
  });
});
