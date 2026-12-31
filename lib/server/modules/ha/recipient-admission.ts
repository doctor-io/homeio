import "server-only";

import { LocalRecordStore } from "./local-record";
import { checkpointScopeSchema, type CheckpointScope } from "./replica-manifest";
import { ClusterStateError, type ClusterState } from "./state";

/** One durable key reservation at a time. A different checkpoint cannot
 * allocate a key until its predecessor has actually committed. */
export class RecipientAdmissionStore {
  private readonly record: LocalRecordStore<CheckpointScope>;
  constructor(directory: string) {
    this.record = new LocalRecordStore(directory, "recipient-admission.json", value => checkpointScopeSchema.parse(value));
  }
  async load(): Promise<CheckpointScope | null> {
    try { return await this.record.load(); }
    catch (error) {
      if ((error as ClusterStateError).code === "missing") return null;
      throw error;
    }
  }
  async reserve(request: CheckpointScope, committedCheckpointId: string | null): Promise<void> {
    const scope = checkpointScopeSchema.parse(request);
    await this.record.initialize(() => scope);
    await this.record.update(previous => {
      if (JSON.stringify(previous) === JSON.stringify(scope)) return previous;
      if (previous.checkpointId === scope.checkpointId) {
        throw new ClusterStateError("conflict", "recipient-same-checkpoint");
      }
      if (previous.checkpointId !== committedCheckpointId) {
        throw new ClusterStateError("conflict", "recipient-checkpoint-pending",
          "an earlier copy reservation has not committed yet");
      }
      return scope;
    });
  }
}

/** Accept a recipient request only from the configured active peer and plan. */
export function validateRecipientRequest(value: unknown, state: ClusterState, peer: string,
  config: { peerNodeId: string; planDigest: string }): CheckpointScope {
  const scope = checkpointScopeSchema.parse(value);
  if (scope.planDigest !== config.planDigest) {
    throw new ClusterStateError("conflict", "plan-digest-mismatch",
      "the main computer copied under a different saved setup (folders) than this computer has");
  }
  if (state.role !== "standby" || state.operation || !state.membership ||
      state.membership.primaryNodeId !== peer || config.peerNodeId !== peer ||
      scope.sourceNodeId !== peer || scope.targetNodeId !== state.nodeId ||
      scope.clusterId !== state.membership.clusterId || scope.generation !== state.membership.generation) {
    throw new ClusterStateError("conflict", "control-peer-mismatch",
      `role=${state.role} generation=${state.membership?.generation ?? "none"} copyGeneration=${scope.generation}`);
  }
  return scope;
}
