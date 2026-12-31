import "server-only";

import type { ReplicaCheckpointJournal } from "./checkpoint-journal";
import { activeReceiveCheckpointId } from "./progress";
import type { RecipientAdmissionStore } from "./recipient-admission";
import { ClusterStateError } from "./state";

/**
 * Auto-recovery of a stale unfinished copy on the receiving computer.
 *
 * A copy that fails or is interrupted (app folder error, restart,
 * network drop) leaves two durable leftovers here: a recipient
 * reservation and possibly a pending journal entry. Before this, every
 * retry blocked forever on "peer-checkpoint-pending" and only a manual
 * expert discard could clear it.
 *
 * Recovery discards ONLY that uncommitted pending checkpoint, and only
 * when all of these hold:
 * - owner: the pending copy's source is the authenticated peer asking
 *   (the main computer of this pair), at this generation;
 * - operation: no receive is running in this process, and the owner
 *   asserts it holds its copy lock with no copy running there (it asks
 *   at the start of a fresh Copy, before capturing anything);
 * - history: the pending checkpoint extends the committed head (the
 *   journal validates this on load), so discarding it cannot lose or
 *   rewrite committed data. Staged bytes are left on disk.
 * Age is recorded and reported; a reservation younger than the grace
 * window is only recovered on the owner's explicit fresh-copy request
 * (which proves its previous copy ended), never by a passive status
 * read. A pending copy owned by a running receive still blocks, in
 * plain words.
 */
export const STALE_PENDING_GRACE_MS = 30_000;

export type PendingRecoveryResult = {
  recovered: boolean;
  /** Checkpoint id discarded, when recovered. */
  discardedCheckpointId: string | null;
  committedCheckpointDigest: string | null;
  pending: boolean;
  detail: string;
};

export async function recoverStalePendingCheckpoint(options: {
  journal: ReplicaCheckpointJournal | null;
  reservation: RecipientAdmissionStore;
  /** Authenticated peer node id (the copy owner / main computer). */
  ownerNodeId: string;
  generation: number;
  /** Owner asserts: fresh copy starting, no copy running on the owner. */
  ownerFreshCopy: boolean;
  nowMs?: number;
  /** Injectable for tests; defaults to the in-process receive registry. */
  activeReceiveId?: string | null;
}): Promise<PendingRecoveryResult> {
  const nowMs = options.nowMs ?? Date.now();
  const ledger = options.journal
    ? await options.journal.load().catch((error: unknown) => {
        if ((error as ClusterStateError).code === "missing") return null;
        throw error;
      })
    : null;
  const committed = ledger?.committed ?? null;
  const committedDigest = committed?.set.digest ?? null;
  const committedId = committed?.set.scope.checkpointId ?? null;
  const journalPending = ledger?.pending ?? null;
  const reservation = await options.reservation.loadRecord();
  const reservedScope = reservation?.scope ?? null;
  const reservationPending = reservedScope !== null &&
    reservedScope.checkpointId !== committedId;

  if (!journalPending && !reservationPending) {
    return {
      recovered: false, discardedCheckpointId: null,
      committedCheckpointDigest: committedDigest, pending: false,
      detail: "no unfinished copy",
    };
  }

  const pendingId = journalPending?.set.scope.checkpointId ??
    reservedScope?.checkpointId ?? null;
  const pendingSource = journalPending?.set.scope.sourceNodeId ??
    reservedScope?.sourceNodeId ?? null;
  const pendingGeneration = journalPending?.set.scope.generation ??
    reservedScope?.generation ?? null;
  const ageMs = reservation?.reservedAtMs != null
    ? Math.max(0, nowMs - reservation.reservedAtMs) : null;

  const blocked = (detail: string): PendingRecoveryResult => ({
    recovered: false, discardedCheckpointId: null,
    committedCheckpointDigest: committedDigest, pending: true, detail,
  });

  // Operation check: a receive running here owns the pending copy.
  const activeId = options.activeReceiveId !== undefined
    ? options.activeReceiveId : activeReceiveCheckpointId();
  if (activeId !== null) {
    return blocked(
      `a copy is still being received on this computer (checkpoint ${activeId.slice(0, 8)}); ` +
      "wait for it to finish, then copy again");
  }
  // Owner check: only the pair's main computer may clear its own copy.
  if (pendingSource !== options.ownerNodeId ||
      pendingGeneration !== options.generation) {
    return blocked(
      "the unfinished copy does not belong to the current main computer " +
      `at generation ${options.generation}, so it was not cleared automatically`);
  }
  // Age / fresh-copy check: a passive read never clears a young
  // reservation (its owner may still be preparing that copy); the
  // owner's explicit fresh-Copy request proves the old copy ended.
  if (!options.ownerFreshCopy &&
      (ageMs === null || ageMs < STALE_PENDING_GRACE_MS)) {
    return blocked(
      ageMs === null
        ? "an unfinished copy from an earlier attempt is still recorded; press Copy latest data now on the main computer and it will be cleared safely"
        : `an unfinished copy from ${Math.round(ageMs / 1000)}s ago is still recorded; press Copy latest data now on the main computer and it will be cleared safely`);
  }
  if (!options.ownerFreshCopy && journalPending?.stage === "verified") {
    // A verified-but-uncommitted checkpoint is only discarded on the
    // owner's fresh-copy request, never by age alone.
    return blocked(
      "a checked but unfinished copy is recorded; press Copy latest data now on the main computer and it will be cleared safely");
  }

  // Discard journal pending first (exact digest CAS), then the
  // reservation (exact checkpoint id). Either failing closed leaves
  // the other for the next attempt; committed history is untouched.
  if (journalPending && options.journal && ledger) {
    await options.journal.discardPending(ledger.revision, journalPending.set.digest);
  }
  if (reservationPending && reservedScope) {
    await options.reservation.clearStale(reservedScope.checkpointId);
  }
  return {
    recovered: true, discardedCheckpointId: pendingId,
    committedCheckpointDigest: committedDigest, pending: false,
    detail:
      `cleared unfinished copy ${pendingId?.slice(0, 8) ?? ""} ` +
      `(${journalPending ? `stage ${journalPending.stage}` : "reservation only"}` +
      `${ageMs !== null ? `, started ${Math.round(ageMs / 1000)}s ago` : ", age unknown (older record)"}); ` +
      "the last finished copy was kept",
  };
}
