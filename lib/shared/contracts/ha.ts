/** Native high-availability status. Never includes keys, tokens or paths. */
export type HaRole = "standalone" | "primary" | "standby" | "quarantined" | "unknown";

/** Live copy progress from real transfer counters. Percent/ETA are null
 * when the total is not known yet — the UI shows an indeterminate bar and
 * honest counts instead of inventing a percentage. */
export type HaCopyProgress = {
  active: boolean;
  /** Plain stage shown to the operator. */
  stage: "preparing" | "copying" | "checking" | "done" | "failed" | "idle";
  direction: "sending" | "receiving" | null;
  /** 0-100, or null when total bytes are unknown. */
  percent: number | null;
  bytesTransferred: number;
  bytesTotal: number | null;
  filesTransferred: number | null;
  filesTotal: number | null;
  /** Bytes per second over the recent window, or null before it is known. */
  speedBytesPerSecond: number | null;
  etaSeconds: number | null;
  /** Plain current folder/app label, e.g. "app data folder". */
  currentLabel: string | null;
  startedAtMs: number | null;
  updatedAtMs: number;
  /** Plain finish/fail sentence for the bottom toast. */
  message: string | null;
};

export type HaStatus = {
  /** HOMEIO_HA_ENABLED opt-in on this node. */
  enabled: boolean;
  /** HA state directory configured (HOMEIO_HA_STATE_DIR). */
  configured: boolean;
  role: HaRole;
  /** This node may run protected workloads / shared writers right now. */
  sharedWrites: boolean;
  /** Machine-readable reason when sharedWrites is false. */
  reason: string;
  nodeId: string | null;
  clusterId: string | null;
  generation: number | null;
  primaryNodeId: string | null;
  members: string[];
  operation: {
    kind: "switchover" | "failback";
    stage: "prepared" | "isolated" | "checkpointed" | "committed";
    targetNodeId: string;
  } | null;
  /** Automatic failover is never enabled without safe fencing/quorum. */
  automaticFailover: "disabled-no-fencing";
  checkedAt: string;
  enrollment?: HaEnrollmentStatus;
  /** This computer's live copy progress (sending or receiving). */
  copyProgress?: HaCopyProgress;
  /** The other computer's live copy progress, when it could be asked. */
  peerCopyProgress?: HaCopyProgress | null;
  /** When the last copy finished on this computer, from the activity log. */
  lastCopyAtMs?: number | null;
  /** Automatic copy interval in minutes, or null when Off (manual only). */
  replicationIntervalMinutes?: number | null;
  /** Real next scheduled copy attempt on the main computer, when known. */
  nextCopyAtMs?: number | null;
};

/**
 * One sanitized HA audit-ring entry for the Logs view. The audit store's
 * strict schema only ever persists these enum/number/uuid fields — no
 * secrets, join codes, tokens, paths or free-form error text can appear.
 */
export type HaAuditLogEntry = {
  sequence: number;
  timestampMs: number;
  code:
    | "pairing" | "preflight" | "admission" | "membership" | "connection"
    | "replication" | "capacity" | "isolation" | "handoff" | "activation"
    | "ingress" | "recovery";
  result: "started" | "succeeded" | "blocked" | "failed" | "cancelled";
  reason?:
    | "identity" | "generation" | "incompatible" | "capacity" | "unreachable"
    | "timeout" | "integrity" | "interrupted" | "ownership" | "unsupported"
    | "io" | "busy" | "stale" | "cancelled"
    | "plan-mismatch" | "checkpoint-pending" | "app-not-stopped"
    | "app-state-unknown" | "dataset-mismatch" | "peer-rejected"
    | "switch-grant-mismatch" | "config-missing" | "tunnel";
  peerId?: string;
  operationId?: string;
  generation?: number;
  bytes?: number;
  durationMs?: number;
};

export type HaAuditLog = {
  /** HA enabled + state directory configured on this node. */
  enabled: boolean;
  /** Newest first, bounded by the audit ring capacity. */
  events: HaAuditLogEntry[];
  /** Entries rotated out of the ring before the oldest returned entry. */
  lost: number;
  /** Plain-language notice when the log could not be read right now
   * (e.g. the record was busy); events is empty in that case. */
  notice?: string;
};

/** Display-only enrollment progress; never contains invitation secrets or grants. */
export type HaEnrollmentStatus =
  | { status: "none" | "unavailable" }
  | { status: "issued"; invitationId: string; expiresAt: number }
  | { status: "pending"; nodeId: string; certificatePin: string; autoSetup?: boolean; setupPort?: number }
  | { status: "prepared" | "claiming" | "claimed" | "admission-received"; autoSetup?: boolean };
