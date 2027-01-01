import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HA_AUDIT_CAPACITY, HaAuditStore } from "../audit";

let root: string;
let dir: string;
let nodeId: string;
let audit: HaAuditStore;
const event = { code: "replication", result: "succeeded" } as const;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "homeio-ha-audit-"));
  dir = join(root, "audit");
  nodeId = randomUUID();
  audit = new HaAuditStore(dir, nodeId);
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe("HA durable audit ring", () => {
  it("requires explicit initialization, persists sequence and validates local identity", async () => {
    await expect(audit.append(event)).rejects.toMatchObject({ code: "missing" });
    await audit.initialize();
    const first = await audit.append(event);
    const restarted = new HaAuditStore(dir, nodeId);
    await restarted.initialize();
    expect(await restarted.append({ ...event, bytes: 12 })).toMatchObject({ sequence: 2 });
    expect(await restarted.tail(0, 1)).toEqual({ earliest: 1, latest: 2, lost: 0, events: [first] });
    await expect(new HaAuditStore(dir, randomUUID()).tail()).rejects.toMatchObject({ code: "invalid" });
    expect((await stat(join(dir, "ha-events.json"))).mode & 0o777).toBe(0o600);
  });

  it("rotates within a fixed record size and reports lost history", async () => {
    await audit.initialize();
    for (let i = 0; i < HA_AUDIT_CAPACITY + 3; i++) {
      await audit.append({
        ...event, peerId: randomUUID(), operationId: randomUUID(),
        generation: 1, bytes: Number.MAX_SAFE_INTEGER, durationMs: 9999,
      });
    }
    const page = await audit.tail(0, 2);
    expect(page).toMatchObject({ earliest: 4, latest: 131, lost: 3 });
    expect(page.events.map(entry => entry.sequence)).toEqual([4, 5]);
    expect((await audit.tail(5, 128)).events).toHaveLength(126);
    expect((await stat(join(dir, "ha-events.json"))).size).toBeLessThan(65536);
    await expect(audit.tail(132)).rejects.toMatchObject({ code: "conflict" });
    await expect(audit.tail(0, 129)).rejects.toMatchObject({ code: "invalid" });
  });

  it("serves the log snapshot while the record is busy (concurrent writer/reader)", async () => {
    await audit.initialize();
    await audit.append(event);
    // A held record lock used to make every Logs poll fail "HA state:
    // busy" — readers excluded each other. The snapshot read must succeed
    // while locked reads/writes still report busy.
    await mkdir(join(dir, ".state-lock"), { mode: 0o700 });
    await expect(audit.tail()).rejects.toMatchObject({ code: "busy" });
    await expect(audit.append(event)).rejects.toMatchObject({ code: "busy" });
    const snapshot = await audit.tailSnapshot(0, 128);
    expect(snapshot.events).toHaveLength(1);
    expect(snapshot.events[0]).toMatchObject({ sequence: 1, code: "replication" });
  });

  it("rejects unsafe metadata before writing and never silently repairs missing or corrupt records", async () => {
    await audit.initialize();
    const file = join(dir, "ha-events.json");
    const before = await readFile(file, "utf8");
    const unsafe = { ...event, token: "test-only-secret" };
    await expect(audit.append(unsafe)).rejects.toMatchObject({ code: "invalid" });
    expect(await readFile(file, "utf8")).toBe(before);
    await writeFile(file, JSON.stringify({ ...JSON.parse(before), nextSequence: 2 }));
    await expect(audit.append(event)).rejects.toMatchObject({ code: "invalid" });
    await rm(file);
    await expect(audit.initialize()).rejects.toMatchObject({ code: "missing" });
  });
});
