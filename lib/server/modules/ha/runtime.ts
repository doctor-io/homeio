import "server-only";

import { lstat, readFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { serverEnv } from "@/lib/server/env";
import type { HaStatus } from "@/lib/shared/contracts/ha";
import { startupDisposition } from "./startup-policy";
import { parseClusterState, type ClusterState } from "./state";

/**
 * Runtime role guard. Disabled and unconfigured: no HA files or timers. If a state root is
 * configured, enrollment evidence must still be checked even when disabled.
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
  __homeioHaRuntime?: {
    cached: Cached | null; timer: NodeJS.Timeout | null;
    refreshVersion: number; transitions: number;
    verifyOwnership?: (state: ClusterState) => Promise<boolean>;
    grantVerified?: { clusterId: string; generation: number; nodeId: string };
  };
};
const store = globalCache.__homeioHaRuntime ??= { cached: null, timer: null, refreshVersion: 0, transitions: 0 };

/** Register the peer ownership probe (service layer). Used on every refresh
 * of a multi-member primary unless a caller passes its own verifier. */
export function setHaOwnershipVerifier(
  verify: ((state: ClusterState) => Promise<boolean>) | undefined,
): void { store.verifyOwnership = verify; }

/** Record that this process verified a signed handoff grant promoting this
 * node at this generation. Ownership then holds for exactly that state
 * until reboot (after which the peer probe must re-verify). */
export function markHaGrantOwnership(state: ClusterState): void {
  if (state.role === "primary" && state.membership) {
    store.grantVerified = {
      clusterId: state.membership.clusterId,
      generation: state.membership.generation, nodeId: state.nodeId,
    };
  }
}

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
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      // An initialized record directory with a missing file is a damaged
      // record, not a positively absent one.
      try { await lstat(dirname(path)); return undefined; }
      catch (parentError) {
        if ((parentError as NodeJS.ErrnoException).code === "ENOENT") return null;
      }
    }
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
  const grantVerified = store.grantVerified?.clusterId === state.membership.clusterId &&
    store.grantVerified?.generation === state.membership.generation &&
    store.grantVerified?.nodeId === state.nodeId;
  const verifier = verifyOwnership ?? store.verifyOwnership;
  const verified = state.membership.members.length === 1 || grantVerified ||
    (verifier ? await verifier(state).catch(() => false) : false);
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

/** Invalidate cached ownership before any durable membership/state change.
 * In-flight reads must not publish stale authority while a transition runs. */
export function beginHaStateTransition(): () => void {
  store.transitions += 1;
  store.refreshVersion += 1;
  store.cached = null;
  let finished = false;
  return () => {
    if (finished) return;
    finished = true;
    store.transitions -= 1;
    store.refreshVersion += 1;
    store.cached = null;
  };
}

export async function refreshHaRuntime(options?: {
  verifyOwnership?: (state: ClusterState) => Promise<boolean>;
}): Promise<HaStatus> {
  const version = ++store.refreshVersion;
  const enabled = haEnabled();
  const paths = haPaths();
  const publish = (cached: Cached): HaStatus => {
    if (version !== store.refreshVersion || store.transitions) {
      return { ...cached.status, sharedWrites: false, reason: "operation-in-progress" };
    }
    store.cached = cached;
    return cached.status;
  };
  if (!enabled && !paths && !serverEnv.HOMEIO_HA_STATE_DIR) {
    const status = { ...baseStatus(false, false),
      role: "standalone" as const, sharedWrites: true, reason: "standalone" };
    return publish({ status, state: null, ownershipVerified: true, refreshedAtMs: Date.now() });
  }
  if (!paths) {
    const status = { ...baseStatus(enabled, false), reason: "not-configured" };
    return publish({ status, state: null, ownershipVerified: false, refreshedAtMs: Date.now() });
  }
  const [rawState, rawMarker] = await Promise.all([
    readJsonOrNull(join(paths.state, "state.json")),
    readJsonOrNull(join(paths.marker, "enrollment.json")),
  ]);
  const disposition = startupDisposition(enabled, rawState, rawMarker);
  let state: ClusterState | null = null;
  try { state = rawState ? parseClusterState(rawState) : null; } catch { state = null; }
  const decision = disposition.sharedWrites
    ? { sharedWrites: true, reason: disposition.reason, ownershipVerified: true }
    : await ownershipDecision(state, disposition.reason, options?.verifyOwnership);
  const freshStandalone = rawMarker === null && (rawState === null || state?.role === "standalone");
  const status = {
    ...statusFor(state, decision), enabled,
    // The UI may offer explicit create/join on an uninitialized node, but
    // this alone never permits protected writes.
    role: freshStandalone ? "standalone" as const : state?.role ?? "unknown" as const,
  };
  return publish({ status, state, ownershipVerified: decision.ownershipVerified, refreshedAtMs: Date.now() });
}

export async function getHaStatus(): Promise<HaStatus> {
  if (!store.cached || Date.now() - store.cached.refreshedAtMs >= 15_000) {
    return refreshHaRuntime();
  }
  return store.cached.status;
}

/** Synchronous guard for service chokepoints. Known standalone bypasses HA;
 * configured installations require a fresh, affirmative disposition. */
export function haSharedWritesAllowed(): boolean {
  if (store.transitions) return false;
  if (!haEnabled() && !serverEnv.HOMEIO_HA_STATE_DIR) return true;
  return store.cached?.status.sharedWrites === true &&
    Date.now() - store.cached.refreshedAtMs < 15_000;
}

export function assertHaSharedWriter(): void {
  if (!haSharedWritesAllowed()) {
    throw new HaRoleError(store.cached?.status.reason ?? "not-initialized");
  }
}

/** Refresh configured HA installations, including disabled but enrolled nodes. */
export async function startHaRuntime(options?: {
  verifyOwnership?: (state: ClusterState) => Promise<boolean>;
}): Promise<HaStatus> {
  const status = await refreshHaRuntime(options);
  if ((haEnabled() || haStateDirectory()) && !store.timer) {
    store.timer = setInterval(() => {
      void refreshHaRuntime(options).catch(() => undefined);
    }, 5_000);
    store.timer.unref?.();
  }
  return status;
}

export function stopHaRuntimeForTests(): void {
  if (store.timer) clearInterval(store.timer);
  store.timer = null;
  store.refreshVersion += 1;
  store.cached = null;
}
