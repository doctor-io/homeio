import "server-only";

import { z } from "zod";
import { LocalRecordStore } from "./local-record";
import { checkpointScopeSchema, type CheckpointScope } from "./replica-manifest";
import { ClusterStateError, type ClusterState } from "./state";

/**
 * One durable key reservation at a time. A different checkpoint cannot
 * allocate a key until its predecessor has actually committed — or
 * until the predecessor is proven stale (see checkpoint-recovery.ts:
 * owner is the authenticated peer, no receive is running here, and the
 * owner asserts no copy is running there) and is discarded. Committed
 * history is never touched by recovery.
 *
 * Record shape: { scope, reservedAtMs }. Records written before the
 * timestamp existed are a bare scope; they still load, with age
 * unknown (null), so an already-approved pair upgrades in place.
 */
const recordSchema = z.union([
  z.strictObject({
    scope: checkpointScopeSchema.nullable(),
    reservedAtMs: z.number().int().nonnegative().nullable(),
  }),
  checkpointScopeSchema.transform(scope => ({ scope, reservedAtMs: null })),
]);
export type RecipientReservation = z.infer<typeof recordSchema>;

export class RecipientAdmissionStore {
  private readonly record: LocalRecordStore<RecipientReservation>;
  constructor(directory: string) {
    this.record = new LocalRecordStore(
      directory, "recipient-admission.json", value => recordSchema.parse(value));
  }
  async loadRecord(): Promise<RecipientReservation | null> {
    try { return await this.record.load(); }
    catch (error) {
      if ((error as ClusterStateError).code === "missing") return null;
      throw error;
    }
  }
  async load(): Promise<CheckpointScope | null> {
    return (await this.loadRecord())?.scope ?? null;
  }
  async reserve(request: CheckpointScope, committedCheckpointId: string | null): Promise<void> {
    const scope = checkpointScopeSchema.parse(request);
    await this.record.initialize(() => ({ scope, reservedAtMs: Date.now() }));
    await this.record.update(previous => {
      if (!previous.scope) return { scope, reservedAtMs: Date.now() };
      if (JSON.stringify(previous.scope) === JSON.stringify(scope)) return previous;
      if (previous.scope.checkpointId === scope.checkpointId) {
        throw new ClusterStateError("conflict", "recipient-same-checkpoint");
      }
      if (previous.scope.checkpointId !== committedCheckpointId) {
        throw new ClusterStateError("conflict", "recipient-checkpoint-pending",
          "an earlier copy reservation has not committed yet");
      }
      return { scope, reservedAtMs: Date.now() };
    });
  }
  /**
   * Replace a proven-stale reservation with the new copy's scope.
   * Only the exact stale checkpoint id may be replaced; anything else
   * (a newer reservation, a running copy) fails closed.
   */
  async replaceStale(
    staleCheckpointId: string, request: CheckpointScope,
  ): Promise<void> {
    const scope = checkpointScopeSchema.parse(request);
    await this.record.update(previous => {
      if (previous.scope?.checkpointId !== staleCheckpointId) {
        throw new ClusterStateError("conflict", "recipient-checkpoint-pending",
          "the earlier copy reservation changed while recovering it");
      }
      return { scope, reservedAtMs: Date.now() };
    });
  }
  /** Clear exactly this reservation (stale recovery before a new copy).
   * Committed history lives in the journal, never here, so clearing a
   * reservation cannot lose committed data. */
  async clearStale(staleCheckpointId: string): Promise<void> {
    await this.record.update(previous => {
      if (previous.scope?.checkpointId !== staleCheckpointId) {
        throw new ClusterStateError("conflict", "recipient-checkpoint-pending",
          "the earlier copy reservation changed while recovering it");
      }
      return { scope: null, reservedAtMs: Date.now() };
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
