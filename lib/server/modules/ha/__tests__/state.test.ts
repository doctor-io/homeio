import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { newStandaloneState, parseClusterState, validateSuccessor } from "../state";

describe("cluster state", () => {
  it("creates distinct standalone identities and no membership", () => {
    const a = newStandaloneState();
    expect(a.nodeId).not.toBe(newStandaloneState().nodeId);
    expect(parseClusterState(a)).toEqual(a);
    expect(a).toMatchObject({ role: "standalone", membership: null, revision: 0 });
  });

  it("rejects unsupported versions, extra fields, and malformed role state", () => {
    const state = newStandaloneState();
    expect(() => parseClusterState({ ...state, version: 2 })).toThrow("invalid");
    expect(() => parseClusterState({ ...state, role: "primary" })).toThrow("invalid");
    expect(() => parseClusterState({ ...state, extra: true })).toThrow("invalid");
  });

  it("validates unique membership and authoritative primary", () => {
    const state = newStandaloneState();
    const peer = randomUUID();
    const membership = { clusterId: randomUUID(), generation: 1, primaryNodeId: peer, members: [state.nodeId, peer] };
    const standby = { ...state, revision: 1, role: "standby", membership };
    expect(parseClusterState(standby).role).toBe("standby");
    expect(() => parseClusterState({ ...standby, role: "primary" })).toThrow("invalid");
    expect(() => parseClusterState({ ...standby, membership: { ...membership, members: [peer, peer] } })).toThrow("invalid");
    expect(() => parseClusterState({ ...standby, membership: { ...membership, primaryNodeId: randomUUID() } })).toThrow("invalid");
  });

  it("rejects stale revisions, identity changes and ownership changes without a generation advance", () => {
    const state = newStandaloneState();
    const peer = randomUUID();
    const standby = parseClusterState({
      ...state, revision: 1, role: "standby",
      membership: { clusterId: randomUUID(), generation: 2, primaryNodeId: peer, members: [state.nodeId, peer] },
    });
    expect(() => validateSuccessor(standby, { ...standby, nodeId: peer })).toThrow();
    expect(() => validateSuccessor(standby, standby)).toThrow("conflict");
    expect(() => validateSuccessor(standby, {
      ...standby, revision: 2, role: "primary", membership: { ...standby.membership, primaryNodeId: state.nodeId },
    })).toThrow("conflict");
  });
});
