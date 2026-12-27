import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

vi.mock("@/lib/server/storage/data-root", () => ({ resolveStoreStacksRoot: vi.fn() }));
import { resolveStoreStacksRoot } from "@/lib/server/storage/data-root";
import { readPreviousCompose, rememberPreviousCompose } from "../compose-history";

let root: string;
let compose: string;
let revision: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "compose-history-"));
  vi.mocked(resolveStoreStacksRoot).mockReturnValue(root);
  await mkdir(path.join(root, "app"));
  compose = path.join(root, "app", "docker-compose.yml");
  revision = path.join(root, "app", ".docker-compose.yml.homeio-previous");
  await writeFile(compose, "new");
});

afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe("previous Compose revision", () => {
  it("retains the replaced YAML privately and replaces older revisions", async () => {
    expect(await readPreviousCompose(compose)).toBeNull();
    await rememberPreviousCompose(compose, "old");
    expect(await readPreviousCompose(compose)).toBe("old");
    expect((await stat(revision)).mode & 0o777).toBe(0o600);
    await rememberPreviousCompose(compose, "older");
    expect(await readPreviousCompose(compose)).toBe("older");
    expect(await readFile(compose, "utf8")).toBe("new");
  });

  it("does not replace history for an unchanged file or oversized revision", async () => {
    await rememberPreviousCompose(compose, "old");
    await rememberPreviousCompose(compose, "new");
    await rememberPreviousCompose(compose, "x".repeat(1024 * 1024 + 1));
    expect(await readPreviousCompose(compose)).toBe("old");
  });

  it("does not read a symlink or follow it when writing", async () => {
    const secret = path.join(root, "secret");
    await writeFile(secret, "secret", { mode: 0o600 });
    await symlink(secret, revision);
    expect(await readPreviousCompose(compose)).toBeNull();
    await rememberPreviousCompose(compose, "old");
    expect(await readPreviousCompose(compose)).toBe("old");
    expect(await readFile(secret, "utf8")).toBe("secret");
  });

  it("refuses a symlinked compose and paths outside the managed stack root", async () => {
    const target = path.join(root, "outside.yml");
    await writeFile(target, "outside");
    await rm(compose);
    await symlink(target, compose);
    await rememberPreviousCompose(compose, "old");
    expect(await readPreviousCompose(compose)).toBeNull();
    expect(await readPreviousCompose(target)).toBeNull();
  });
});
