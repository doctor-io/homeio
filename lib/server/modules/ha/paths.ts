import "server-only";

import { isAbsolute, join } from "node:path";
import { serverEnv } from "@/lib/server/env";

/**
 * Node-local HA layout under HOMEIO_HA_STATE_DIR. All private, excluded
 * from replication and backups by installer policy. Kept in its own light
 * module so auth session continuity can find the identity/trust records
 * without importing the HA runtime (Docker, timers, ownership probes).
 */
export function haEnabled(): boolean {
  return serverEnv.HOMEIO_HA_ENABLED === true;
}

export function haStateDirectory(): string | null {
  const dir = serverEnv.HOMEIO_HA_STATE_DIR;
  return dir && isAbsolute(dir) ? dir : null;
}

export function haPaths() {
  const root = haStateDirectory();
  if (!root) return null;
  return {
    root,
    state: join(root, "state"),
    marker: join(root, "marker"),
    identity: join(root, "identity"),
    pairing: join(root, "pairing"),
    joinIntent: join(root, "join-intent"),
    audit: join(root, "audit"),
    journal: join(root, "journal"),
    recipient: join(root, "recipient"),
    stage: join(root, "stage"),
    spool: join(root, "spool"),
    config: join(root, "config"),
  };
}
