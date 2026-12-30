/** Native high-availability status. Never includes keys, tokens or paths. */
export type HaRole = "standalone" | "primary" | "standby" | "quarantined" | "unknown";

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
};
