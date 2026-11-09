import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/modules/files/network-storage", () => ({}));
vi.mock("@/lib/server/modules/files/path-resolver", () => ({}));
vi.mock("@/lib/server/modules/notifications/service", () => ({}));
vi.mock("@/lib/server/modules/system/settings-store", () => ({}));

import { decryptFile, encryptFile } from "@/lib/server/modules/system/offsite-backup";

describe("off-site copy encryption", () => {
  it("reads back exactly what it wrote, and only with the password", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "offsite-"));
    const original = Buffer.concat([Buffer.from("backup "), Buffer.alloc(300_000, 7)]);
    await writeFile(path.join(dir, "a.tar.gz"), original);
    await encryptFile(path.join(dir, "a.tar.gz"), path.join(dir, "a.enc"), "correct horse");
    const sealed = await readFile(path.join(dir, "a.enc"));
    expect(sealed.subarray(0, 7).toString()).toBe("HOMEIO1");
    expect(sealed.includes(Buffer.from("backup "))).toBe(false);

    await decryptFile(path.join(dir, "a.enc"), path.join(dir, "b.tar.gz"), "correct horse");
    expect((await readFile(path.join(dir, "b.tar.gz"))).equals(original)).toBe(true);
    await expect(decryptFile(path.join(dir, "a.enc"), path.join(dir, "c.tar.gz"), "wrong")).rejects.toThrow();
  });
});
