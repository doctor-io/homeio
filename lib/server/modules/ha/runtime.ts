import "server-only";

import { readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { serverEnv } from "@/lib/server/env";
import type { HaStatus } from "@/lib/shared/contracts/ha";
import { startupDisposition } from "./startup-policy";
import { parseClusterState, type ClusterState } from "./state";

/**
 * Runtime role guard. Disabled (default): one boolean read, shared writes
 * allowed, no files touched, no timers — existing installs are unaffected.
 * Enabled: disposition is derived fail-closed from durable state + enrollment
 * marker and cached in a globalThis singleton (production bundles duplicate
 * module state). A clustered primary additionally needs ownership verified
 * against a peer (or a single-member cluster) before shared writes open;
 * local files alone never grant ownership after a reboot/restore.
 */
export class HaRoleError extends Error {
  readonly code = "ha_not_primary";
  readonly status = 409;
  constructor(readonly reason: string) {
    super(`High availability: this node is not the active writer (${reason})`);
    this.name = "HaRoleError";
  }
}

type Cached = {
  status: HaStatus;
  state: ClusterState | null;
  ownershipVerified: boolean;
  refreshedAtMs: number;
};

const globalCache = globalThis as typeof globalThis & {
  __homeioHaRuntime?: { cached: Cached | null; timer: NodeJS.Timeout | null };
};
const store = globalCache.__homeioHaRuntime ??= { cached: null, timer: null };

export function haEnabled(): boolean {
  return serverEnv.HOMEIO_HA_ENABLED === true;
}

export function haStateDirectory(): string | null {
  const dir = serverEnv.HOMEIO_HA_STATE_DIR;
  return dir && isAbsolute(dir) ? dir : null;
}

/** Node-local HA layout under HOMEIO_HA_STATE_DIR. All private, excluded
 * from replication and backups by installer policy. */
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

async function readJsonOrNull(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as unknown;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    return undefined; // unreadable/corrupt: fail closed, never "absent"
  }
}

function baseStatus(enabled: boolean, configured: boolean): HaStatus {
  return {
    enabled, configured, role: "unknown", sharedWrites: false,
    reason: "missing-or-invalid", nodeId: null, clusterId: null,
    generation: null, primaryNodeId: null, members: [], operation: null,
    automaticFailover: "disabled-no-fencing", checkedAt: new Date().toISOString(),
  };
}

/**
 * Refresh the cached disposition from durable records. `verifyOwnership`
 * is supplied by the control plane (peer status probe); without it a
 * multi-member primary stays blocked with ownership-required.
 */
async function ownershipDecision(
  state: ClusterState | null, dispositionReason: string,
  verifyOwnership?: (state: ClusterState) => Promise<boolean>,
): Promise<{ sharedWrites: boolean; reason: string; ownershipVerified: boolean }> {
  if (state?.role !== "primary" || !state.membership || state.operation ||
      dispositionReason !== "ownership-required") {
    return { sharedWrites: false, reason: dispositionReason, ownershipVerified: false };
  }
  const verified = state.membership.members.length === 1 ||
    (verifyOwnership ? await verifyOwnership(state).catch(() => false) : false);
  return verified
    ? { sharedWrites: true, reason: "primary-verified", ownershipVerified: true }
    : { sharedWrites: false, reason: dispositionReason, ownershipVerified: false };
}

function statusFor(state: ClusterState | null, decision: {
  sharedWrites: boolean; reason: string;
}): HaStatus {
  return {
    ...baseStatus(true, true),
    role: state?.role ?? "unknown",
    sharedWrites: decision.sharedWrites, reason: decision.reason,
    nodeId: state?.nodeId ?? null,
    clusterId: state?.membership?.clusterId ?? null,
    generation: state?.membership?.generation ?? null,
    primaryNodeId: state?.membership?.primaryNodeId ?? null,
    members: state?.membership?.members ?? [],
    operation: state?.operation ? {
      kind: state.operation.kind, stage: state.operation.stage,
      targetNodeId: state.operation.targetNodeId,
    } : null,
  };
}

export async function refreshHaRuntime(options?: {
  verifyOwnership?: (state: ClusterState) => Promise<boolean>;
}): Promise<HaStatus> {
  if (!haEnabled()) {
    const status = { ...baseStatus(false, haStateDirectory() !== null),
      role: "standalone" as const, sharedWrites: true, reason: "standalone" };
    store.cached = { status, state: null, ownershipVerified: true, refreshedAtMs: Date.now() };
    return status;
  }
  const paths = haPaths();
  if (!paths) {
    const status = { ...baseStatus(true, false), reason: "not-configured" };
    store.cached = { status, state: null, ownershipVerified: false, refreshedAtMs: Date.now() };
    return status;
  }
  const [rawState, rawMarker] = await Promise.all([
    readJsonOrNull(join(paths.state, "state.json")),
    readJsonOrNull(join(paths.marker, "enrollment.json")),
  ]);
  const disposition = startupDisposition(true, rawState, rawMarker);
  let state: ClusterState | null = null;
  try { state = rawState ? parseClusterState(rawState) : null; } catch { state = null; }
  const decision = disposition.sharedWrites
    ? { sharedWrites: true, reason: disposition.reason, ownershipVerified: true }
    : await ownershipDecision(state, disposition.reason, options?.verifyOwnership);
  const status = statusFor(state, decision);
  store.cached = { status, state, ownershipVerified: decision.ownershipVerified, refreshedAtMs: Date.now() };
  return status;
}

export async function getHaStatus(): Promise<HaStatus> {
  if (!haEnabled()) return refreshHaRuntime();
  if (!store.cached || Date.now() - store.cached.refreshedAtMs > 15_000) {
    return refreshHaRuntime();
  }
  return store.cached.status;
}

/** Synchronous guard for service chokepoints. Disabled = always allowed.
 * Enabled but never refreshed = blocked (fail closed) until boot refresh. */
export function haSharedWritesAllowed(): boolean {
  if (!haEnabled()) return true;
  return store.cached?.status.sharedWrites === true;
}

export function assertHaSharedWriter(): void {
  if (!haSharedWritesAllowed()) {
    throw new HaRoleError(store.cached?.status.reason ?? "not-initialized");
  }
}

/** Start the enabled-only refresh loop. No-op when disabled. */
export async function startHaRuntime(options?: {
  verifyOwnership?: (state: ClusterState) => Promise<boolean>;
}): Promise<HaStatus> {
  const status = await refreshHaRuntime(options);
  if (haEnabled() && !store.timer) {
    store.timer = setInterval(() => {
      void refreshHaRuntime(options).catch(() => undefined);
    }, 15_000);
    store.timer.unref?.();
  }
  return status;
}

export function stopHaRuntimeForTests(): void {
  if (store.timer) clearInterval(store.timer);
  store.timer = null;
  store.cached = null;
}
