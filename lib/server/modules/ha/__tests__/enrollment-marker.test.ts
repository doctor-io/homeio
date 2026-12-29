import { randomUUID } from "node:crypto";
import { mkdtemp, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ClusterStateStore } from "../state-store";
import { EnrollmentMarkerStore } from "../enrollment-marker";
import { startupDisposition } from "../startup-policy";
import { prepareManualTransfer, advanceManualTransfer } from "../manual-transfer";

let root: string;
let statePath: string;
let markerPath: string;
let stateStore: ClusterStateStore;
let markerStore: EnrollmentMarkerStore;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "homeio-ha-marker-"));
  statePath = join(root, "state");
  markerPath = join(root, "marker");
  stateStore = new ClusterStateStore(statePath);
  markerStore = new EnrollmentMarkerStore(markerPath, statePath);
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

async function enroll() {
  const local = await stateStore.initialize();
  const primary = await stateStore.compareAndSwap(0, {
    ...local, revision: 1, role: "primary",
    membership: { clusterId: randomUUID(), primaryNodeId: local.nodeId, generation: 1, members: [local.nodeId] },
  });
  const marker = await markerStore.initialize(primary);
  return { primary, marker };
}

describe("independent enrollment marker", () => {
  it("rejects overlapping or relative locations", () => {
    expect(() => new EnrollmentMarkerStore(statePath, statePath)).toThrow("unsafe-path");
    expect(() => new EnrollmentMarkerStore(join(statePath, "marker"), statePath)).toThrow("unsafe-path");
    expect(() => new EnrollmentMarkerStore(root, statePath)).toThrow("unsafe-path");
    expect(() => new EnrollmentMarkerStore("marker", statePath)).toThrow("unsafe-path");
  });
  it("rejects a nested marker reached through a symlinked parent alias", async () => {
    const { primary } = await enroll();
    const alias = join(root, "state-alias");
    await symlink(statePath, alias);
    const nested = new EnrollmentMarkerStore(join(alias, "marker"), statePath);
    await expect(nested.initialize(primary)).rejects.toMatchObject({ code: "unsafe-path" });
  });
  it("persists identity and only initializes an enrolled node, not standalone", async () => {
    const local = await stateStore.initialize();
    await expect(markerStore.initialize(local)).rejects.toMatchObject({ code: "conflict" });
    const { primary, marker } = await enroll();
    expect(await new EnrollmentMarkerStore(markerPath, statePath).load()).toEqual(marker);
    expect(await markerStore.initialize(primary)).toEqual(marker);
    expect((await stat(join(markerPath, "enrollment.json"))).mode & 0o777).toBe(0o600);
  });
  it("blocks after state changes until the independent marker catches up", async () => {
    const { primary, marker } = await enroll();
    const peer = randomUUID();
    const next = await stateStore.compareAndSwap(1, {
      ...primary, revision: 2, membership: { ...primary.membership, generation: 2, members: [primary.nodeId, peer] },
    });
    expect(startupDisposition(true, await stateStore.load(), await markerStore.load())).toEqual({ sharedWrites: false, reason: "enrollment-mismatch" });
    const updated = await markerStore.advance(marker, next);
    expect(startupDisposition(true, next, updated)).toEqual({ sharedWrites: false, reason: "ownership-required" });
    await expect(markerStore.advance(marker, next)).rejects.toMatchObject({ code: "conflict" });
    await expect(markerStore.initialize(primary)).rejects.toMatchObject({ code: "conflict" });
  });
  it("rejects rollback of a demoted source even across process restart", async () => {
    const { primary, marker } = await enroll();
    const peer = randomUUID();
    const enrolled = await stateStore.compareAndSwap(1, {
      ...primary, revision: 2, membership: { ...primary.membership, generation: 2, members: [primary.nodeId, peer] },
    });
    let record = await markerStore.advance(marker, enrolled);
    const prepared = await stateStore.compareAndSwap(2, prepareManualTransfer(enrolled, peer, "switchover"));
    record = await markerStore.advance(record, prepared);
    const isolated = await stateStore.compareAndSwap(3, advanceManualTransfer(prepared, { type: "isolation-recorded", operationId: prepared.operation!.id }));
    await markerStore.advance(record, isolated);
    await writeFile(join(statePath, "state.json"), JSON.stringify(enrolled));
    const local = await new ClusterStateStore(statePath).load();
    const independent = await new EnrollmentMarkerStore(markerPath, statePath).load();
    expect(startupDisposition(true, local, independent)).toEqual({ sharedWrites: false, reason: "enrollment-mismatch" });
  });
  it("does not recreate a deleted marker in an existing directory or allow startup without it", async () => {
    const { primary } = await enroll();
    await rm(join(markerPath, "enrollment.json"));
    await expect(markerStore.initialize(primary)).rejects.toMatchObject({ code: "missing" });
    expect(startupDisposition(true, primary, null).sharedWrites).toBe(false);
    expect(startupDisposition(false, primary, null).sharedWrites).toBe(false);
  });
});
