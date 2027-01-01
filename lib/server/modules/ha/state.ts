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
  /** Exact sub-reason, e.g. "peer-checkpoint-pending" or, when the throw
   * site did not name one, its source site "adapters.ts:612". A bare
   * "conflict" with no sub-reason must never reach the operator or the
   * log again — that vagueness hid the real sync failure in the lab. */
  readonly reason: string;
  /** Optional safe plain-language detail (app/dataset names and statuses
   * the operator already sees; never secrets, tokens or raw paths). */
  readonly detail?: string;
  constructor(
    readonly code: "invalid" | "busy" | "conflict" | "missing" | "unsafe-path",
    reason?: string,
    detail?: string,
  ) {
    const resolved = reason ?? throwSite();
    super(`HA state: ${code} (${resolved})${detail ? `: ${detail}` : ""}`);
    this.name = "ClusterStateError";
    this.reason = resolved;
    this.detail = detail;
  }
}

/**
 * First stack frame outside this file, as "file:line".
 *
 * The production Docker image runs bundled/minified JavaScript
 * (.next/server/chunks/*.js, dist-server/*.js), so matching only
 * .ts/.tsx frames made every unnamed conflict report the useless
 * reason "unknown-site" in the WSL/DinD lab — the exact failure was
 * masked. Accept every JS/TS frame shape Node emits, skip this file
 * and Node internals, and only fall back when the stack has no frame
 * at all.
 */
export function reasonFromStack(stack: string): string {
  for (const line of stack.split("\n").slice(1)) {
    const match =
      /\((?:[^)]*\/)?([A-Za-z0-9._-]+\.(?:tsx?|jsx?|mjs|cjs)):(\d+):\d+\)/.exec(line) ??
      /at (?:[^ ]*\/)?([A-Za-z0-9._-]+\.(?:tsx?|jsx?|mjs|cjs)):(\d+):\d+/.exec(line);
    if (match && match[1] !== "state.ts" && match[1] !== "state.js") {
      return `${match[1]}:${match[2]}`;
    }
  }
  return "unknown-site";
}

function throwSite(): string {
  return reasonFromStack(new Error().stack ?? "");
}

/** Conflict with an exact sub-reason (+ optional safe plain detail). */
export function conflictError(reason: string, detail?: string): ClusterStateError {
  return new ClusterStateError("conflict", reason, detail);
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

/**
 * Receiving-side handoff, in two durable steps mirroring the source journal so
 * the enrollment marker never advances more than one generation at a time:
 * standby (gen G, owner=source) -> quarantined (gen G+1, owner=null) ->
 * primary (gen G+2, owner=self). Shape only: the signed handoff grant and a
 * verified committed checkpoint are checked by handoff.ts before either step.
 * A quarantined former source whose operation is committed may reconcile to
 * standby at the same generation once reverse replication is verified; it can
 * never return directly to primary. A merely prepared (not yet isolated)
 * transfer may be aborted back to primary; isolated/checkpointed may not.
 */
function validOperationExit(previous: ClusterState, next: ClusterState): boolean {
  const before = previous.membership!;
  const after = next.membership!;
  const op = previous.operation;
  if (!op || next.operation) return false;
  const sameGeneration = after.generation === before.generation;
  if (op.stage === "prepared") {
    return sameGeneration && previous.role === "primary" && next.role === "primary" &&
      after.primaryNodeId === previous.nodeId;
  }
  return sameGeneration && op.stage === "committed" && previous.role === "quarantined" &&
    next.role === "standby" && after.primaryNodeId === op.targetNodeId &&
    after.primaryNodeId !== previous.nodeId;
}

function validOwnershipTransition(previous: ClusterState, next: ClusterState): boolean {
  const before = previous.membership;
  const after = next.membership;
  if (!before || !after || !sameMembers(before, after)) return false;
  if (previous.operation || next.operation) return validOperationExit(previous, next);
  const step = `${previous.role}->${next.role}`;
  if (after.generation !== before.generation + 1) return false;
  if (step === "standby->quarantined") {
    return before.primaryNodeId !== null && before.primaryNodeId !== previous.nodeId &&
      after.primaryNodeId === null;
  }
  if (step === "quarantined->primary") {
    return before.primaryNodeId === null && after.primaryNodeId === previous.nodeId;
  }
  return false;
}

function validMemberRemoval(previous: ClusterState, next: ClusterState): boolean {
  const before = previous.membership!;
  const after = next.membership!;
  const removed = before.members.filter(id => !after.members.includes(id));
  if (!removed.length) return true;
  const added = after.members.filter(id => !before.members.includes(id));
  return previous.role === "primary" && removed.length === 1 && added.length === 0 &&
    removed[0] !== before.primaryNodeId && after.members.length >= 1;
}

/** The local store rejects regressive ownership and journal rewrites. This is
 * not distributed fencing: shape-valid transitions still require the signed
 * handoff protocol (handoff.ts) and verified isolation/checkpoint evidence.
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
  if (validOwnershipTransition(previous, next)) return next;
  if (previous.operation || next.operation) {
    if (!same || !validJournalProgress(previous, next) ||
        (!previous.operation && after.generation !== before.generation)) fail();
    return next;
  }
  if (next.role !== previous.role || before.primaryNodeId !== after.primaryNodeId) fail();
  if (after.generation !== before.generation + (same ? 0 : 1)) fail();
  if (next.role === "quarantined") fail();
  // Membership may grow (admission) or shrink by exactly one non-primary
  // member removed by the primary itself (revocation is checked by caller
  // against durable peer trust before this transition is recorded).
  if (!validMemberRemoval(previous, next)) fail();
  return next;
}

/**
 * A checkpoint may be captured/signed/transferred either as ordinary
 * replication (no operation) or as the final checkpoint of a prepared manual
 * transfer to exactly that target. Prepared alone does not fence writes: the
 * coordinator must quiesce workloads and hold the operation lock first, and
 * isolation is recorded immediately after the final checkpoint commits on
 * the target. Isolated/checkpointed/committed sources can never checkpoint.
 */
export function checkpointOperationAllowed(
  state: ClusterState, sourceNodeId: string, targetNodeId: string,
): boolean {
  if (!state.operation) return true;
  const op = state.operation;
  return op.stage === "prepared" && state.nodeId === sourceNodeId &&
    op.sourceNodeId === sourceNodeId && op.targetNodeId === targetNodeId;
}

/** A node may receive a replica checkpoint as a standby, or as a quarantined
 * former primary whose handoff committed (reverse replication before it
 * reconciles back to standby). Quarantined nodes never serve writes. */
export function replicaTargetAllowed(state: ClusterState): boolean {
  if (!state.membership || state.membership.primaryNodeId === state.nodeId) return false;
  if (state.role === "standby") return state.operation === null;
  return state.role === "quarantined" && state.operation?.stage === "committed" &&
    state.operation.sourceNodeId === state.nodeId &&
    state.membership.primaryNodeId === state.operation.targetNodeId;
}
