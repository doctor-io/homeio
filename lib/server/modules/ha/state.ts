import "server-only";

import { randomUUID } from "node:crypto";
import { z } from "zod";

// Local cluster metadata is deliberately separate from replicated Homeio data.
// This foundation is not an authorization or promotion mechanism.
const id = z.uuid();
const counter = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const membership = z.strictObject({
  clusterId: id,
  generation: counter.positive(),
  primaryNodeId: id.nullable(),
  members: z.array(id).min(1),
});

const transfer = z.strictObject({
  id,
  kind: z.enum(["switchover", "failback"]),
  stage: z.enum(["prepared", "isolated", "checkpointed", "committed"]),
  sourceNodeId: id,
  targetNodeId: id,
  sourceGeneration: counter.positive().max(Number.MAX_SAFE_INTEGER - 2),
  checkpointDigest: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
});

const stateSchema = z.strictObject({
  version: z.literal(1),
  nodeId: id,
  revision: counter,
  role: z.enum(["standalone", "primary", "standby", "quarantined"]),
  membership: membership.nullable(),
  operation: transfer.nullable(),
}).superRefine((state, ctx) => {
  const cluster = state.membership;
  const invalid = () => ctx.addIssue({ code: "custom", message: "Inconsistent cluster state" });
  if (state.role === "standalone") {
    if (cluster !== null || state.operation !== null) invalid();
    return;
  }
  if (!cluster) { invalid(); return; }
  const members = new Set(cluster.members);
  if (members.size !== cluster.members.length || !members.has(state.nodeId)) invalid();
  if (cluster.primaryNodeId !== null && !members.has(cluster.primaryNodeId)) invalid();
  if (state.role === "primary" && cluster.primaryNodeId !== state.nodeId) invalid();
  if (state.role === "standby" && (!cluster.primaryNodeId || cluster.primaryNodeId === state.nodeId)) invalid();
  if (state.role === "quarantined" && cluster.primaryNodeId === state.nodeId) invalid();
  if (state.operation && !validTransferState(state)) invalid();
});

function validTransferState(state: {
  nodeId: string;
  role: string;
  membership: z.infer<typeof membership> | null;
  operation: z.infer<typeof transfer> | null;
}): boolean {
  const { membership: cluster, operation: op } = state;
  if (!cluster || !op || op.sourceNodeId !== state.nodeId ||
      op.targetNodeId === state.nodeId || !cluster.members.includes(op.targetNodeId)) return false;
  const expected = {
    prepared: { role: "primary", generation: op.sourceGeneration, owner: state.nodeId, checkpoint: false },
    isolated: { role: "quarantined", generation: op.sourceGeneration + 1, owner: null, checkpoint: false },
    checkpointed: { role: "quarantined", generation: op.sourceGeneration + 1, owner: null, checkpoint: true },
    committed: { role: "quarantined", generation: op.sourceGeneration + 2, owner: op.targetNodeId, checkpoint: true },
  }[op.stage];
  return state.role === expected.role && cluster.generation === expected.generation &&
    cluster.primaryNodeId === expected.owner && (op.checkpointDigest !== null) === expected.checkpoint;
}

export type ClusterState = z.infer<typeof stateSchema>;

export class ClusterStateError extends Error {
  constructor(readonly code: "invalid" | "busy" | "conflict" | "missing" | "unsafe-path") {
    super(`HA state: ${code}`);
    this.name = "ClusterStateError";
  }
}

export function parseClusterState(value: unknown): ClusterState {
  const result = stateSchema.safeParse(value);
  if (!result.success) throw new ClusterStateError("invalid");
  return result.data;
}

/** Only called by an explicit initialization workflow, never on server startup. */
export function newStandaloneState(): ClusterState {
  return {
    version: 1, nodeId: randomUUID(), revision: 0, role: "standalone",
    membership: null, operation: null,
  };
}

type Membership = NonNullable<ClusterState["membership"]>;
function sameMembers(a: Membership, b: Membership) {
  const ids = new Set(a.members);
  return a.members.length === b.members.length && b.members.every(member => ids.has(member));
}

function validEnrollment(previous: ClusterState, next: ClusterState) {
  if (!next.membership) return !previous.membership && next.role === "standalone";
  if (next.operation !== null) return false;
  if (next.role === "primary") {
    return next.membership.generation === 1 && next.membership.members.length === 1;
  }
  return next.role === "standby" && next.membership.members.length >= 2;
}

const stages = ["prepared", "isolated", "checkpointed", "committed"] as const;
function validJournalProgress(previous: ClusterState, next: ClusterState) {
  const before = previous.operation;
  const after = next.operation;
  if (!after) return false;
  if (!before) return after.stage === "prepared" && previous.role === "primary";
  return after.id === before.id && after.kind === before.kind &&
    after.sourceNodeId === before.sourceNodeId && after.targetNodeId === before.targetNodeId &&
    after.sourceGeneration === before.sourceGeneration &&
    stages.indexOf(after.stage) === stages.indexOf(before.stage) + 1 &&
    (before.checkpointDigest === null || after.checkpointDigest === before.checkpointDigest);
}

/** The local store rejects regressive ownership and journal rewrites. This is
 * not distributed fencing. No receiving-side promotion or detach is supported
 * until authenticated handoff/recovery protocols are implemented.
 */
export function validateSuccessor(previous: ClusterState, candidate: unknown): ClusterState {
  const next = parseClusterState(candidate);
  const fail = () => { throw new ClusterStateError("conflict"); };
  if (next.nodeId !== previous.nodeId || next.revision !== previous.revision + 1) fail();
  const before = previous.membership;
  const after = next.membership;
  if (!before) {
    if (!validEnrollment(previous, next)) fail();
    return next;
  }
  if (!after || before.clusterId !== after.clusterId) throw new ClusterStateError("conflict");
  const same = sameMembers(before, after);
  if (previous.operation || next.operation) {
    if (!same || !validJournalProgress(previous, next) ||
        (!previous.operation && after.generation !== before.generation)) fail();
    return next;
  }
  if (next.role !== previous.role || before.primaryNodeId !== after.primaryNodeId) fail();
  if (after.generation !== before.generation + (same ? 0 : 1)) fail();
  // An isolated node must reconcile through a future explicit recovery protocol,
  // and a primary cannot remove members without an authenticated revoke protocol.
  if (next.role === "quarantined" || !before.members.every(id => after.members.includes(id))) fail();
  return next;
}
