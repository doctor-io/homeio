import "server-only";

import { isDeepStrictEqual } from "node:util";
import { createAdmissionReceipt } from "./admission-receipt";
import { markerForState, type EnrollmentMarkerStore } from "./enrollment-marker";
import { inspectPeerCertificate, type NodeIdentity } from "./node-identity";
import type { PairingStore } from "./pairing";
import { verifyPreflightApproval } from "./preflight";
import { ClusterStateError, validateSuccessor } from "./state";
import type { ClusterStateStore } from "./state-store";

function conflict(): never { throw new ClusterStateError("conflict"); }

/** Resume an explicit primary approval after interrupted durable writes.
 * No recovery is inferred from an unanchored marker or roster; workloads
 * are not started or transferred by enrollment. */
export async function completePrimaryAdmission(ports: {
  stateStore: ClusterStateStore;
  markerStore: EnrollmentMarkerStore;
  pairing: PairingStore;
  identity: NodeIdentity;
}, options: { invitationId: string; certificate: string; evidence: unknown }) {
  const { invitationId, certificate, evidence } = options;
  let state = await ports.stateStore.load();
  if (state.role !== "primary" || !state.membership || state.operation ||
      ports.identity.nodeId !== state.nodeId) conflict();
  const marker = await ports.markerStore.load();
  const primaryPin = inspectPeerCertificate(ports.identity.certificate, state.nodeId).pin;
  let grant = await ports.pairing.admissionProgress(state, invitationId);
  if (!grant) {
    if (!isDeepStrictEqual(marker, markerForState(state))) conflict();
    grant = await ports.pairing.stageApproval(state, primaryPin, invitationId, certificate, evidence);
  }
  if (grant.peer.certificate !== certificate || grant.sourceRevision === undefined) conflict();
  const approval = verifyPreflightApproval(evidence, {
    invitationId, clusterId: state.membership.clusterId, primaryNodeId: state.nodeId,
    generation: grant.sourceGeneration, targetNodeId: grant.peer.nodeId,
  });
  if (approval.planDigest !== grant.preflightPlanDigest) conflict();

  if (state.revision === grant.sourceRevision) {
    if (!isDeepStrictEqual(marker, markerForState(state))) conflict();
    const next = validateSuccessor(state, {
      ...state, revision: state.revision + 1,
      membership: { ...state.membership, generation: state.membership.generation + 1,
        members: [...state.membership.members, grant.peer.nodeId] },
    });
    const previousMarker = markerForState(state);
    state = await ports.stateStore.compareAndSwap(state.revision, next);
    await ports.markerStore.advance(previousMarker, state);
  } else if (!isDeepStrictEqual(marker, markerForState(state))) {
    // Only a staged, revision-anchored approval can repair the exact
    // predecessor marker after a successful membership CAS.
    const previousMarker = { ...markerForState(state), revision: grant.sourceRevision,
      generation: grant.sourceGeneration };
    if (grant.status !== "staged" || !isDeepStrictEqual(marker, previousMarker)) conflict();
    await ports.markerStore.advance(previousMarker, state);
  }

  if (grant.status === "staged") {
    await ports.pairing.activateApproved(state, invitationId, evidence);
  }
  const currentState = await ports.stateStore.load();
  if (!isDeepStrictEqual(currentState, state) ||
      !isDeepStrictEqual(await ports.markerStore.load(), markerForState(state))) conflict();
  const receipt = await createAdmissionReceipt(state, ports.identity, ports.pairing, invitationId);
  return { state, receipt };
}
