import "server-only";

import { parseClusterState, type ClusterState } from "./state";
import { parseEnrollmentMarker, type EnrollmentMarker } from "./enrollment-marker";

export type StartupDisposition =
  | { sharedWrites: true; reason: "standalone" }
  | { sharedWrites: false; reason: "missing-or-invalid" | "enrollment-mismatch" |
      "ownership-required" | "standby" | "quarantined" | "operation-in-progress" };

function matchingEnrollment(state: ClusterState, record: EnrollmentMarker) {
  return state.membership !== null && record.nodeId === state.nodeId &&
    record.clusterId === state.membership.clusterId && record.generation === state.membership.generation &&
    record.revision === state.revision;
}

function enrolledDisposition(state: ClusterState): StartupDisposition {
  if (state.operation) return { sharedWrites: false, reason: "operation-in-progress" };
  if (state.role === "quarantined") return { sharedWrites: false, reason: "quarantined" };
  if (state.role === "standby") return { sharedWrites: false, reason: "standby" };
  return { sharedWrites: false, reason: "ownership-required" };
}

/**
 * null = positively confirmed absent. undefined/unreadable/unknown inputs fail
 * closed. A clustered primary never receives write permission just from local
 * files, even if both files agree: both can be stale after a machine restore.
 */
export function startupDisposition(enabled: boolean, localState: unknown, marker: unknown): StartupDisposition {
  const blocked = (reason: Exclude<StartupDisposition["reason"], "standalone">): StartupDisposition =>
    ({ sharedWrites: false, reason });
  if (typeof enabled !== "boolean" || localState === undefined || marker === undefined) return blocked("missing-or-invalid");
  try {
    const state = localState === null ? null : parseClusterState(localState);
    if (!enabled && marker === null && (!state || state.role === "standalone")) {
      return { sharedWrites: true, reason: "standalone" };
    }
    if (!state || marker === null || !state.membership) return blocked("missing-or-invalid");
    const record = parseEnrollmentMarker(marker);
    if (!enabled || !matchingEnrollment(state, record)) return blocked("enrollment-mismatch");
    return enrolledDisposition(state);
  } catch {
    return blocked("missing-or-invalid");
  }
}

export type RestartFenceAction = "fence" | "restore" | "none";

/**
 * Docker restart-policy fencing disposition. An enrolled node that is not
 * the verified writer (standby, quarantined, unverified primary, enrollment
 * mismatch, operation in progress, damaged records) must have protected
 * containers' restart policies disabled and the containers stopped, or a
 * daemon/host reboot resurrects them as a second writer. Policies are
 * restored only for a verified primary. A fresh/standalone node is not
 * enrolled yet: its containers are its own and are left alone.
 */
export function restartFenceAction(input: {
  enrolled: boolean; sharedWrites: boolean; reason: string;
}): RestartFenceAction {
  if (!input.enrolled) return "none";
  if (input.sharedWrites && input.reason === "primary-verified") return "restore";
  return "fence";
}
