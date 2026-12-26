import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let root: string;
vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/env", async (original) => {
  const { serverEnv } = await original<typeof import("@/lib/server/env")>();
  return { serverEnv: { ...serverEnv, get FILES_ROOT() { return root; }, get STORE_STACKS_ROOT() { return path.join(root, "stacks"); } } };
});

const room = vi.hoisted(() => ({ freeBytes: null as number | null, onDataDisk: false }));
vi.mock("@/lib/server/modules/files/disk-room", () => ({ readDiskRoom: async () => room }));

import { cancelResumableUpload, receiveUploadPiece, resumableUploadState } from "@/lib/server/modules/files/resumable-upload";

const film = { userId: "u1", destinationPath: "films", name: "a.mkv", size: 10, modified: 1, includeHidden: false };
const bytes = (text: string) => new Blob([text]).stream();
/** Sends some bytes, then dies like a lost connection. */
const cutAfter = (text: string) => {
  let sent = false;
  return new ReadableStream({
    async pull(controller) {
      if (sent) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        return controller.error(new Error("aborted"));
      }
      sent = true;
      controller.enqueue(new TextEncoder().encode(text));
    },
  });
};
const inFilms = () => readdir(path.join(root, "films"));

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "homeio-resume-"));
  await mkdir(path.join(root, "films"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe("a file sent in pieces", () => {
  it("goes on after a cut and only then takes its name", async () => {
    expect(await resumableUploadState(film)).toEqual({ received: 0 });
    expect(await receiveUploadPiece(film, 0, bytes("0123"))).toEqual({ received: 4 });
    await expect(receiveUploadPiece(film, 4, cutAfter("45"))).rejects.toThrow();
    expect(await inFilms()).toEqual([expect.stringMatching(/^\.homeio-upload-/)]);

    const { received } = await resumableUploadState(film);
    expect(received).toBe(6);
    expect(await receiveUploadPiece(film, received, bytes("6789"))).toEqual({ received: 10, result: "uploaded" });
    expect(await inFilms()).toEqual(["a.mkv"]);
    expect(await readFile(path.join(root, "films/a.mkv"), "utf8")).toBe("0123456789");
    expect(await readdir(path.join(root, "stacks/.uploads"))).toEqual([]);
  });

  it("never leaves a hole, and takes the same piece twice", async () => {
    await receiveUploadPiece(film, 0, bytes("0123"));
    expect(await receiveUploadPiece(film, 8, bytes("89"))).toEqual({ received: 4 });
    expect(await receiveUploadPiece(film, 0, bytes("0123"))).toEqual({ received: 4 });
    await receiveUploadPiece(film, 4, bytes("456789"));
    expect(await readFile(path.join(root, "films/a.mkv"), "utf8")).toBe("0123456789");
  });

  it("does not mix two files, or two people's, of the same name", async () => {
    await receiveUploadPiece(film, 0, bytes("0123"));
    expect(await resumableUploadState({ ...film, modified: 2 })).toEqual({ received: 0 });
    expect(await resumableUploadState({ ...film, userId: "u2" })).toEqual({ received: 0 });
  });

  it("never replaces a file, even one that came in meanwhile", async () => {
    await receiveUploadPiece(film, 0, bytes("0123"));
    await writeFile(path.join(root, "films/a.mkv"), "mine");
    expect(await resumableUploadState(film)).toMatchObject({ result: "skipped" });
    expect(await readFile(path.join(root, "films/a.mkv"), "utf8")).toBe("mine");
  });

  it("refuses more bytes than announced, and a path that climbs out", async () => {
    await expect(receiveUploadPiece(film, 0, bytes("0123456789!"))).rejects.toThrow("changed while");
    expect(await inFilms()).toEqual([]);
    expect(await receiveUploadPiece({ ...film, name: "../../x" }, 0, bytes("x"))).toMatchObject({ result: "skipped" });
    await expect(receiveUploadPiece({ ...film, destinationPath: "../.." }, 0, bytes("x"))).rejects.toThrow();
  });

  it("refuses a file that cannot fit, and gives back what it had taken", async () => {
    room.freeBytes = 20;
    await receiveUploadPiece(film, 0, bytes("0123"));
    room.freeBytes = 5; // Something else filled the disk: 6 bytes are still to come.
    await expect(receiveUploadPiece(film, 4, bytes("4567"))).rejects.toMatchObject({ statusCode: 507 });
    expect(await inFilms()).toEqual([]);
    expect(await readdir(path.join(root, "stacks/.uploads"))).toEqual([]);

    room.freeBytes = 1000;
    room.onDataDisk = true;
    await expect(receiveUploadPiece(film, 0, bytes("0123"))).rejects.toMatchObject({ statusCode: 507 });
    room.freeBytes = null;
    expect(await receiveUploadPiece(film, 0, bytes("0123"))).toEqual({ received: 4 });
  });

  it("does not fail in the second tab when the first one finishes the same file", async () => {
    await receiveUploadPiece(film, 0, bytes("0123"));
    let finish = () => {};
    const firstTabDone = new Promise<void>((resolve) => (finish = resolve));
    const slow = receiveUploadPiece(film, 4, new ReadableStream({
      async start(controller) {
        await firstTabDone;
        controller.enqueue(new TextEncoder().encode("456789"));
        controller.close();
      },
    }));
    await new Promise((resolve) => setTimeout(resolve, 15));
    await receiveUploadPiece(film, 4, bytes("456789"));
    finish();
    expect(await slow).toEqual({ received: 10, result: "skipped" });
    expect(await readFile(path.join(root, "films/a.mkv"), "utf8")).toBe("0123456789");
  });

  it("drops what arrived on a cancel, and after a week without news", async () => {
    await receiveUploadPiece(film, 0, bytes("0123"));
    await cancelResumableUpload(film);
    expect(await inFilms()).toEqual([]);

    const other = { ...film, name: "b.mkv" };
    await receiveUploadPiece(film, 0, bytes("0123"));
    await receiveUploadPiece(other, 0, bytes("0123"));
    const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    const notes = path.join(root, "stacks/.uploads");
    for (const id of await readdir(notes)) await utimes(path.join(notes, id), old, old);
    const forgotten = (await inFilms())[0];
    await utimes(path.join(root, "films", forgotten), old, old);

    await resumableUploadState({ ...film, name: "c.mkv" });
    expect(await inFilms()).toHaveLength(1);
    expect(await inFilms()).not.toContain(forgotten);
  });
});
