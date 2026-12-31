import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ClusterStateStore } from "../state-store";
import { randomUUID } from "node:crypto";
import { prepareManualTransfer, advanceManualTransfer } from "../manual-transfer";
import { startupDisposition } from "../startup-policy";

let root: string;
let directory: string;
let store: ClusterStateStore;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "homeio-ha-"));
  directory = join(root, "state");
  store = new ClusterStateStore(directory);
});

afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe("local cluster state storage", () => {
  it("does not touch storage until explicit use; initializes with private permissions and persists identity", async () => {
    await expect(store.load()).rejects.toMatchObject({ code: "missing" });
    const initial = await store.initialize();
    expect(await new ClusterStateStore(directory).load()).toEqual(initial);
    expect(await store.initialize()).toEqual(initial);
    expect((await stat(join(directory, "state.json"))).mode & 0o777).toBe(0o600);
  });

  it("enforces compare and swap and preserves data after a rejected update", async () => {
    const initial = await store.initialize();
    const next = { ...initial, revision: 1 };
    await expect(store.compareAndSwap(0, next)).resolves.toEqual(next);
    await expect(store.compareAndSwap(0, next)).rejects.toMatchObject({ code: "conflict" });
    expect(await store.load()).toEqual(next);
  });

  it("fails closed on corrupt state instead of regenerating identity", async () => {
    await store.initialize();
    await writeFile(join(directory, "state.json"), "{");
    await expect(store.load()).rejects.toMatchObject({ code: "invalid" });
    await expect(store.initialize()).rejects.toMatchObject({ code: "invalid" });
    expect(await readFile(join(directory, "state.json"), "utf8")).toBe("{");
  });

  it("does not recreate a missing state in an existing directory", async () => {
    await store.initialize();
    await rm(join(directory, "state.json"));
    await expect(store.initialize()).rejects.toMatchObject({ code: "missing" });
    await expect(store.load()).rejects.toMatchObject({ code: "missing" });
  });

  it("rejects oversized state before parsing", async () => {
    await store.initialize();
    await writeFile(join(directory, "state.json"), Buffer.alloc(65537));
    await expect(store.load()).rejects.toMatchObject({ code: "invalid" });
  });

  it("does not allow two competing updates to the same revision", async () => {
    const initial = await store.initialize();
    const results = await Promise.allSettled([
      store.compareAndSwap(0, { ...initial, revision: 1 }),
      new ClusterStateStore(directory).compareAndSwap(0, { ...initial, revision: 1 }),
    ]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect((await store.load()).revision).toBe(1);
  });

  it("persists demotion across restarts and blocks an older restored state", async () => {
    const initial = await store.initialize();
    const peer = randomUUID();
    const clusterId = randomUUID();
    const primary = await store.compareAndSwap(0, {
      ...initial, revision: 1, role: "primary",
      membership: { clusterId, generation: 1, primaryNodeId: initial.nodeId, members: [initial.nodeId] },
    });
    const enrolled = await store.compareAndSwap(1, {
      ...primary, revision: 2, membership: { ...primary.membership, generation: 2, members: [initial.nodeId, peer] },
    });
    const prepared = await store.compareAndSwap(2, prepareManualTransfer(enrolled, peer, "switchover"));
    const isolated = await store.compareAndSwap(3, advanceManualTransfer(prepared, {
      type: "isolation-recorded", operationId: prepared.operation!.id,
    }));
    const restarted = new ClusterStateStore(directory);
    expect(await restarted.load()).toEqual(isolated);
    const marker = { version: 1, nodeId: initial.nodeId, clusterId, revision: 4, generation: 3 };
    expect(startupDisposition(true, await restarted.load(), marker).sharedWrites).toBe(false);
    // Simulate a state-only rollback in this disposable host-local directory.
    await writeFile(join(directory, "state.json"), JSON.stringify(enrolled));
    expect(startupDisposition(true, await restarted.load(), marker)).toEqual({ sharedWrites: false, reason: "enrollment-mismatch" });
  });

  it("rejects an interrupted lock and does not clear it", async () => {
    await store.initialize();
    await mkdir(join(directory, ".state-lock"), { mode: 0o700 });
    await expect(store.load()).rejects.toMatchObject({ code: "busy" });
    await expect(store.initialize()).rejects.toMatchObject({ code: "busy" });
    expect((await stat(join(directory, ".state-lock"))).isDirectory()).toBe(true);
  });

  it("serves a display snapshot while the record lock is held, without clearing it", async () => {
    const initial = await store.initialize();
    // Simulate a concurrent writer (or leftover lock): decision reads stay
    // fail-closed busy, but the Logs-view snapshot must not fail.
    await mkdir(join(directory, ".state-lock"), { mode: 0o700 });
    await expect(store.load()).rejects.toMatchObject({ code: "busy" });
    await expect(store.loadSnapshot()).resolves.toEqual(initial);
    expect((await stat(join(directory, ".state-lock"))).isDirectory()).toBe(true);
  });

  it("rejects permissive directories and symlinked state files", async () => {
    await store.initialize();
    await chmod(directory, 0o755);
    await expect(store.load()).rejects.toMatchObject({ code: "unsafe-path" });
    await chmod(directory, 0o700);
    const target = join(root, "outside");
    await writeFile(target, "unchanged");
    await rm(join(directory, "state.json"));
    await symlink(target, join(directory, "state.json"));
    await expect(store.initialize()).rejects.toMatchObject({ code: "unsafe-path" });
    expect(await readFile(target, "utf8")).toBe("unchanged");
  });
});
