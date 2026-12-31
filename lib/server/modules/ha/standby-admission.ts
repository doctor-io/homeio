import "server-only";

import { createAdmissionAcknowledgment, verifyAdmissionReceipt } from "./admission-receipt";
import type { EnrollmentMarkerStore } from "./enrollment-marker";
import type { JoinIntentStore } from "./join-intent";
import type { NodeIdentity } from "./node-identity";
import type { PairingStore } from "./pairing";
import type { ClusterStateStore } from "./state-store";
import { ClusterStateError } from "./state";

/** Finish only a previously approved, signed admission. Replaying the exact
 * receipt after interruption is safe: the marker, standby state and trust
 * must each match it. No data is overwritten or workload started. */
export async function completeStandbyAdmission(ports: {
  stateStore: ClusterStateStore;
  markerStore: EnrollmentMarkerStore;
  pairing: PairingStore;
  joinIntent: JoinIntentStore;
  identity: NodeIdentity;
}, receipt: unknown, evidence: unknown) {
  const state = await ports.stateStore.load();
  const intent = await ports.joinIntent.load();
  if (!intent) throw new ClusterStateError("conflict");
  if (intent.status !== "admission-received") {
    await ports.joinIntent.approvePreflight(intent.invitationId, evidence);
  }
  // On retry, do not reset approval or trust a new plan. saveAdmission
  // independently validates the signed receipt against the durable intent.
  await ports.joinIntent.saveAdmission(receipt, ports.identity, state);
  const saved = await ports.joinIntent.load();
  if (!saved) throw new ClusterStateError("conflict");
  const verified = verifyAdmissionReceipt(saved.receipt, saved, ports.identity, state);
  if (verified.standby.revision !== state.revision) {
    // initialize returns the existing record only if it exactly matches.
    await ports.markerStore.initialize(verified.standby);
    await ports.stateStore.compareAndSwap(state.revision, verified.standby);
  }
  // Verify the marker before installing trust, including retries where the
  // standby state was already persisted; damaged/missing records block.
  const marker = await ports.markerStore.load();
  const acknowledgment = createAdmissionAcknowledgment(saved, ports.identity, verified.standby, marker);
  await ports.pairing.installReceivedTrust(receipt, saved, ports.identity, verified.standby);
  return { state: verified.standby, acknowledgment };
}
