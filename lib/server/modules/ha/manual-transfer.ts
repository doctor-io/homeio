import "server-only";

import { randomUUID } from "node:crypto";
import { ClusterStateError, validateSuccessor, type ClusterState } from "./state";

/**
 * Local source-side journal builders, not a fencing or promotion mechanism.
 * The coordinator must prove workload isolation, verify the recovery checkpoint,
 * and authenticate the target's acknowledgement BEFORE calling the relevant step.
 * None of these helpers is an HTTP endpoint or invokes an application/tunnel.
 */
export function prepareManualTransfer(state: ClusterState, targetNodeId: string, kind: "switchover" | "failback"): ClusterState {
  const cluster = state.membership;
  if (state.role !== "primary" || state.operation || !cluster ||
      targetNodeId === state.nodeId || !cluster.members.includes(targetNodeId) ||
      cluster.generation > Number.MAX_SAFE_INTEGER - 2) throw new ClusterStateError("conflict");
  return validateSuccessor(state, {
    ...state, revision: state.revision + 1,
    operation: {
      id: randomUUID(), kind, stage: "prepared",
      sourceNodeId: state.nodeId, targetNodeId, sourceGeneration: cluster.generation,
      checkpointDigest: null,
    },
  });
}

type TransferEvent =
  | { type: "isolation-recorded"; operationId: string }
  | { type: "checkpoint-recorded"; operationId: string; digest: string }
  | { type: "handoff-recorded"; operationId: string };

/** Record evidence already verified by a future trusted coordinator.
 * This intentionally never grants the target permission to start workloads.
 */
export function advanceManualTransfer(state: ClusterState, event: TransferEvent): ClusterState {
  const op = state.operation;
  const cluster = state.membership;
  if (!op || !cluster || op.id !== event.operationId) throw new ClusterStateError("conflict");
  const next = { ...state, revision: state.revision + 1 };
  switch (event.type) {
    case "isolation-recorded":
      return validateSuccessor(state, {
        ...next, role: "quarantined",
        membership: { ...cluster, generation: cluster.generation + 1, primaryNodeId: null },
        operation: { ...op, stage: "isolated" },
      });
    case "checkpoint-recorded":
      return validateSuccessor(state, { ...next, operation: { ...op, stage: "checkpointed", checkpointDigest: event.digest } });
    case "handoff-recorded":
      return validateSuccessor(state, {
        ...next, membership: { ...cluster, generation: cluster.generation + 1, primaryNodeId: op.targetNodeId },
        operation: { ...op, stage: "committed" },
      });
  }
}
