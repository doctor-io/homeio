import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { advanceManualTransfer, prepareManualTransfer } from "../manual-transfer";
import { newStandaloneState, parseClusterState, validateSuccessor } from "../state";
import { startupDisposition } from "../startup-policy";

function primary() {
  const state = newStandaloneState();
  const peer = randomUUID();
  return parseClusterState({
    ...state, revision: 3, role: "primary",
    membership: { clusterId: randomUUID(), generation: 2, primaryNodeId: state.nodeId, members: [state.nodeId, peer] },
  });
}
function marker(state: ReturnType<typeof primary>) {
  return {
    version: 1, nodeId: state.nodeId, clusterId: state.membership?.clusterId,
    revision: state.revision, generation: state.membership?.generation,
  };
}

describe("manual transfer journal", () => {
  it("advances monotonically and leaves the old primary quarantined", () => {
    const initial = primary();
    const target = initial.membership!.members[1]!;
    const prepared = prepareManualTransfer(initial, target, "switchover");
    const operationId = prepared.operation!.id;
    const isolated = advanceManualTransfer(prepared, { type: "isolation-recorded", operationId });
    expect(isolated).toMatchObject({ role: "quarantined", membership: { generation: 3, primaryNodeId: null } });
    const checkpointed = advanceManualTransfer(isolated, { type: "checkpoint-recorded", operationId, digest: "a".repeat(64) });
    const committed = advanceManualTransfer(checkpointed, { type: "handoff-recorded", operationId });
    expect(committed).toMatchObject({ role: "quarantined", membership: { generation: 4, primaryNodeId: target }, operation: { stage: "committed" } });
    for (const state of [prepared, isolated, checkpointed, committed]) {
      expect(startupDisposition(true, state, marker(state)).sharedWrites).toBe(false);
    }
  });
  it("rejects concurrent, self and unknown-target transfers", () => {
    const state = primary();
    expect(() => prepareManualTransfer(state, state.nodeId, "switchover")).toThrow("conflict");
    expect(() => prepareManualTransfer(state, randomUUID(), "switchover")).toThrow("conflict");
    const prepared = prepareManualTransfer(state, state.membership!.members[1]!, "switchover");
    expect(() => prepareManualTransfer(prepared, state.membership!.members[1]!, "switchover")).toThrow("conflict");
  });
  it("rejects skipped stages, replayed operation IDs and malformed digests", () => {
    const state = primary();
    const prepared = prepareManualTransfer(state, state.membership!.members[1]!, "failback");
    const operationId = prepared.operation!.id;
    expect(() => advanceManualTransfer(prepared, { type: "handoff-recorded", operationId })).toThrow();
    expect(() => advanceManualTransfer(prepared, { type: "isolation-recorded", operationId: randomUUID() })).toThrow("conflict");
    const isolated = advanceManualTransfer(prepared, { type: "isolation-recorded", operationId });
    expect(() => advanceManualTransfer(isolated, { type: "isolation-recorded", operationId })).toThrow();
    expect(() => advanceManualTransfer(isolated, { type: "checkpoint-recorded", operationId, digest: "invalid" })).toThrow();
  });
  it("rejects dropping an operation or changing membership during transfer", () => {
    const state = primary();
    const prepared = prepareManualTransfer(state, state.membership!.members[1]!, "switchover");
    // Dropping a merely-prepared operation is the abort path; after isolation
    // the operation can never be dropped (see handoff.test.ts).
    const isolated = advanceManualTransfer(prepared, { type: "isolation-recorded", operationId: prepared.operation!.id });
    expect(() => validateSuccessor(isolated, { ...isolated, revision: isolated.revision + 1, operation: null })).toThrow();
    expect(() => validateSuccessor(prepared, {
      ...prepared, revision: prepared.revision + 1,
      membership: { ...prepared.membership, members: [...prepared.membership!.members, randomUUID()] },
    })).toThrow();
  });
  it("rejects direct promotion, arbitrary demotion, detach and same-generation membership change", () => {
    const state = primary();
    const standby = parseClusterState({ ...state, role: "standby", membership: { ...state.membership, primaryNodeId: state.membership!.members[1]! } });
    expect(() => validateSuccessor(standby, { ...state, revision: standby.revision + 1, membership: { ...state.membership, generation: 3 } })).toThrow("conflict");
    expect(() => validateSuccessor(state, { ...standby, revision: state.revision + 1 })).toThrow("conflict");
    expect(() => validateSuccessor(state, { ...state, revision: state.revision + 1, role: "standalone", membership: null })).toThrow("conflict");
    expect(() => validateSuccessor(state, { ...state, revision: state.revision + 1, membership: { ...state.membership, members: [...state.membership!.members, randomUUID()] } })).toThrow("conflict");
  });
});

describe("cold-start policy", () => {
  it("only allows an explicitly standalone installation with no enrollment evidence", () => {
    expect(startupDisposition(false, null, null)).toEqual({ sharedWrites: true, reason: "standalone" });
    expect(startupDisposition(false, newStandaloneState(), null).sharedWrites).toBe(true);
    expect(startupDisposition(false, undefined, null).sharedWrites).toBe(false);
    expect(startupDisposition(false, null, undefined).sharedWrites).toBe(false);
  });
  it("blocks incomplete enrollment and corrupt, mismatched or rolled-back records", () => {
    const state = primary();
    for (const [enabled, local, record] of [
      [true, state, null],
      [false, state, null],
      [true, null, marker(state)],
      [false, null, marker(state)],
      [true, state, { ...marker(state), revision: state.revision + 1 }],
      [true, state, { ...marker(state), generation: state.membership!.generation - 1 }],
      [true, state, { ...marker(state), nodeId: randomUUID() }],
      [true, "corrupted", marker(state)],
      [true, state, "corrupted"],
    ] as const) {
      expect(startupDisposition(enabled, local, record).sharedWrites).toBe(false);
    }
  });
  it("requires ownership verification even for a matching primary and blocks matching standby", () => {
    const state = primary();
    expect(startupDisposition(true, state, marker(state))).toEqual({ sharedWrites: false, reason: "ownership-required" });
    const standby = parseClusterState({ ...state, role: "standby", membership: { ...state.membership, primaryNodeId: state.membership!.members[1]! } });
    expect(startupDisposition(true, standby, marker(standby))).toEqual({ sharedWrites: false, reason: "standby" });
  });
});
