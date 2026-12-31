import "server-only";

import { readFileSync } from "node:fs";
import { lstat, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { serverEnv } from "@/lib/server/env";
import { dockerCall } from "@/lib/server/modules/docker/engine";
import type { HaStatus } from "@/lib/shared/contracts/ha";
import { restartFenceAction, startupDisposition, type RestartFenceAction } from "./startup-policy";
import { ClusterStateError, parseClusterState, type ClusterState } from "./state";

/**
 * Runtime role guard. Disabled and unconfigured: no HA files or timers. If a state root is
 * configured, enrollment evidence must still be checked even when disabled.
 * Enabled: disposition is derived fail-closed from durable state + enrollment
 * marker and cached in a globalThis singleton (production bundles duplicate
 * module state). A clustered primary additionally needs ownership verified
 * against a peer (or a single-member cluster) before shared writes open;
 * local files alone never grant ownership after a reboot/restore.
 */
/** Plain words for "you cannot change apps here", by role. The main
 * computer's address is included only when it is known from saved setup
 * (on the backup computer the saved peer is the main computer); it is
 * never guessed. */
export function haRoleMessage(options: {
  role?: string | null; reason?: string | null; peerHost?: string | null;
}): string {
  const main = options.peerHost ? `the main computer (${options.peerHost})` : "the main computer";
  if (options.role === "standby" || options.reason === "standby") {
    return "This is the backup computer, so it cannot install or change apps. " +
      `Install or change apps on ${main} instead. ` +
      "The backup computer will get the change when the latest data is copied to it.";
  }
  if (options.role === "quarantined" || options.reason === "quarantined") {
    return "This computer is paused for safety after switching, so it cannot install or change apps yet. " +
      `Use ${main} instead. ` +
      "This computer can be used again after the latest data has been copied back to it.";
  }
  if (options.reason === "operation-in-progress") {
    return "A switch between computers is running, so apps cannot be changed right now. " +
      "Wait for the switch to finish, then try again on the main computer.";
  }
  if (options.role === "primary" || options.reason === "ownership-required") {
    return "This computer cannot install or change apps right now because it could not " +
      "confirm with the other computer that it is the main computer. Check both computers " +
      "are on and can reach each other, wait a few seconds, then try again.";
  }
  return "Backup-computer setup is not finished on this computer, so apps cannot be " +
    "changed here yet. Finish setup in Settings, or use the main computer.";
}

export class HaRoleError extends Error {
  readonly code = "ha_not_primary";
  readonly status = 409;
  readonly statusCode = 409;
  constructor(
    readonly reason: string,
    options: { role?: string | null; peerHost?: string | null } = {},
  ) {
    super(haRoleMessage({ role: options.role, reason, peerHost: options.peerHost }));
    this.name = "HaRoleError";
  }
}

/** The other computer's saved address, read synchronously for the guard
 * message. Best effort only: a missing or odd-looking value means the
 * message simply does not name an address. */
function savedPeerHost(): string | null {
  try {
    const paths = haPaths();
    if (!paths) return null;
    const parsed = JSON.parse(
      readFileSync(join(paths.config, "config.json"), "utf8"),
    ) as { peerEndpoint?: { host?: unknown } };
    const host = parsed.peerEndpoint?.host;
    return typeof host === "string" && /^[A-Za-z0-9][A-Za-z0-9.:-]{0,63}$/.test(host)
      ? host : null;
  } catch { return null; }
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
    fenceAction?: RestartFenceAction | null;
    fenceAttemptAt?: number;
    fenceInFlight?: Promise<void> | null;
    fenceHeld?: boolean;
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
  // Role may be changing: the next refresh must re-enforce fencing at once.
  store.fenceAction = null;
  let finished = false;
  return () => {
    if (finished) return;
    finished = true;
    store.transitions -= 1;
    store.refreshVersion += 1;
    store.cached = null;
  };
}

/**
 * Docker restart-policy resurrection fencing. Stopping a container is not
 * enough: with restart policy "always" (and "unless-stopped" after a host
 * crash) the Docker daemon resurrects it on daemon/host reboot, so a
 * standby/quarantined/unverified node would come back as a second writer.
 * Fencing records each protected container's original policy durably,
 * updates the policy to "no" FIRST, then stops it and verifies both.
 * Restore runs only for a verified primary (see restartFenceAction) and
 * puts the original policies back, optionally restarting what was running
 * when fenced. Any Docker error fails closed: fencing throws and the
 * record keeps the originals for a later restore/retry.
 */
export type DockerCallFn = (path: string, options?: {
  method?: string; body?: unknown; timeoutMs?: number;
}) => Promise<{ statusCode: number; body: string }>;

type FenceRecord = {
  version: 1;
  containers: Record<string, { policy: string; maxRetry: number; wasRunning: boolean }>;
};

const FENCE_RECORD_FILE = "workload-fence.json";
const RESTORABLE_POLICIES = new Set(["no", "always", "unless-stopped", "on-failure"]);

function fenceRecordPath(explicit?: string): string | null {
  if (explicit) return explicit;
  const paths = haPaths();
  return paths ? join(paths.root, FENCE_RECORD_FILE) : null;
}

async function readFenceRecord(path: string | null): Promise<FenceRecord> {
  if (!path) return { version: 1, containers: {} };
  try {
    const parsed = JSON.parse(await readFile(path, "utf8")) as FenceRecord;
    if (parsed.version !== 1 || !parsed.containers ||
        typeof parsed.containers !== "object") throw new Error("bad fence record");
    return parsed;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { version: 1, containers: {} };
    }
    throw error; // corrupt record: fail closed, never overwrite originals
  }
}

async function writeFenceRecord(path: string, record: FenceRecord): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.tmp-${process.pid}`;
  await writeFile(tmp, JSON.stringify(record), { mode: 0o600 });
  await rename(tmp, path);
}

async function dockerJson<T>(docker: DockerCallFn, path: string,
  options?: { method?: string; body?: unknown; timeoutMs?: number }): Promise<T> {
  const response = await docker(path, { timeoutMs: 15_000, ...options });
  if (response.statusCode >= 400) {
    throw new Error(`Docker ${options?.method ?? "GET"} ${path} failed (${response.statusCode})`);
  }
  return (response.body ? JSON.parse(response.body) : null) as T;
}

type ListedContainer = {
  Id: string; Names?: string[]; State?: string; Labels?: Record<string, string>;
};
type InspectedContainer = {
  Name?: string;
  State?: { Running?: boolean; Paused?: boolean; Status?: string };
  HostConfig?: { RestartPolicy?: { Name?: string; MaximumRetryCount?: number } };
};

function containerName(entry: ListedContainer): string {
  return entry.Names?.[0]?.replace(/^\//, "") || entry.Id.slice(0, 12);
}

function isHomeioInfra(entry: ListedContainer): boolean {
  const name = containerName(entry);
  const service = entry.Labels?.["com.docker.compose.service"];
  // Same stock-infra exemption as admission, plus this process's own
  // container (hostname is the container id/name in Docker deployments).
  return (name === "homeio" && service === "homeio") ||
    (name === "homeio-db" && service === "db") ||
    name === hostname() || entry.Id.startsWith(hostname());
}

async function inspectContainer(docker: DockerCallFn, id: string) {
  const info = await dockerJson<InspectedContainer>(
    docker, `/containers/${encodeURIComponent(id)}/json`);
  const policy = info.HostConfig?.RestartPolicy?.Name || "no";
  return {
    name: info.Name?.replace(/^\//, "") || id.slice(0, 12),
    policy,
    maxRetry: info.HostConfig?.RestartPolicy?.MaximumRetryCount ?? 0,
    running: Boolean(info.State?.Running),
    paused: Boolean(info.State?.Paused),
  };
}

async function setRestartPolicy(docker: DockerCallFn, id: string,
  policy: string, maxRetry: number): Promise<void> {
  await dockerJson(docker, `/containers/${encodeURIComponent(id)}/update`, {
    method: "POST",
    body: { RestartPolicy: policy === "on-failure"
      ? { Name: policy, MaximumRetryCount: maxRetry } : { Name: policy } },
  });
  const after = await inspectContainer(docker, id);
  if (after.policy !== policy) {
    // Exact plain reason in the UI/logs, never a generic "unexpected".
    throw new ClusterStateError("conflict", "app-operation-failed",
      `${after.name} restart policy did not become "${policy}"`);
  }
}

export async function fenceProtectedWorkloads(options?: {
  docker?: DockerCallFn;
  recordPath?: string;
  /** Scope to these compose projects / container names (quiesce). The
   * Homeio tunnel connector is always in scope. Unscoped = every
   * non-infrastructure container (standby/quarantine/role loss). */
  projects?: string[];
  names?: string[];
}): Promise<{ fenced: string[] }> {
  const docker = options?.docker ?? dockerCall;
  const recordPath = fenceRecordPath(options?.recordPath);
  let listed: ListedContainer[];
  try {
    listed = await dockerJson<ListedContainer[]>(docker, "/containers/json?all=true");
  } catch (error) {
    // No Docker daemon/socket (native install without Docker): nothing
    // can be resurrected by Docker. Refresh retries, so a daemon that
    // appears later still gets fenced.
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return { fenced: [] };
    throw error;
  }
  if (!Array.isArray(listed)) throw new Error("Docker container list was not an array");
  const scoped = options?.projects || options?.names
    ? (entry: ListedContainer) =>
        containerName(entry) === "homeio-cloudflared" ||
        Boolean(options.projects?.includes(entry.Labels?.["com.docker.compose.project"] ?? "")) ||
        Boolean(options.names?.includes(containerName(entry)))
    : () => true;
  const candidates = listed.filter(entry => !isHomeioInfra(entry) && scoped(entry));
  const inspected = [];
  for (const entry of candidates) {
    inspected.push({ id: entry.Id, ...await inspectContainer(docker, entry.Id) });
  }
  const record = await readFenceRecord(recordPath);
  const needsPolicyChange = inspected.some(c => c.policy !== "no");
  if (needsPolicyChange && !recordPath) {
    throw new Error("HA state directory is not configured; cannot record " +
      "original restart policies before fencing");
  }
  // Persist originals BEFORE changing anything; earliest original wins so
  // a re-fence never records the fenced "no" as the policy to restore.
  let recordDirty = false;
  for (const container of inspected) {
    const existing = record.containers[container.name];
    if (!existing && container.policy !== "no") {
      record.containers[container.name] = {
        policy: container.policy, maxRetry: container.maxRetry,
        wasRunning: container.running,
      };
      recordDirty = true;
    } else if (existing && container.running && !existing.wasRunning) {
      existing.wasRunning = true;
      recordDirty = true;
    }
  }
  if (recordDirty && recordPath) await writeFenceRecord(recordPath, record);
  const fenced: string[] = [];
  for (const container of inspected) {
    // Policy first, then stop: a daemon restart between the two must not
    // resurrect the container.
    if (container.policy !== "no") {
      await setRestartPolicy(docker, container.id, "no", 0);
    }
    if (container.running || container.paused) {
      if (container.paused) {
        await dockerJson(docker,
          `/containers/${encodeURIComponent(container.id)}/unpause`, { method: "POST" })
          .catch(() => undefined);
      }
      const stopped = await docker(
        `/containers/${encodeURIComponent(container.id)}/stop?t=30`,
        { method: "POST", timeoutMs: 45_000 });
      if (stopped.statusCode >= 400 && stopped.statusCode !== 304) {
        throw new Error(`Docker stop for ${container.name} failed (${stopped.statusCode})`);
      }
      const after = await inspectContainer(docker, container.id);
      if (after.running) throw new Error(`Container ${container.name} is still running after stop`);
    }
    if (container.policy !== "no" || container.running || container.paused) {
      fenced.push(container.name);
    }
  }
  return { fenced };
}

/** Restore recorded restart policies. Callers must already have verified
 * this node is the primary writer (runtime disposition, activation, or
 * the lifecycle writer guard); this function never decides role itself. */
export async function restoreProtectedWorkloadRestartPolicies(options?: {
  docker?: DockerCallFn;
  recordPath?: string;
  startWasRunning?: boolean;
}): Promise<{ restored: string[]; dropped: string[] }> {
  const docker = options?.docker ?? dockerCall;
  const recordPath = fenceRecordPath(options?.recordPath);
  const record = await readFenceRecord(recordPath);
  const names = Object.keys(record.containers);
  if (!names.length || !recordPath) return { restored: [], dropped: [] };
  const listed = await dockerJson<ListedContainer[]>(docker, "/containers/json?all=true");
  if (!Array.isArray(listed)) throw new Error("Docker container list was not an array");
  const byName = new Map(listed.map(entry => [containerName(entry), entry]));
  const restored: string[] = [];
  const dropped: string[] = [];
  let firstError: unknown = null;
  for (const name of names) {
    const original = record.containers[name];
    const entry = byName.get(name);
    if (!entry) {
      delete record.containers[name];
      dropped.push(name);
      continue;
    }
    try {
      const policy = RESTORABLE_POLICIES.has(original.policy) ? original.policy : "no";
      await setRestartPolicy(docker, entry.Id, policy, original.maxRetry ?? 0);
      if (options?.startWasRunning && original.wasRunning && policy !== "no") {
        const started = await docker(
          `/containers/${encodeURIComponent(entry.Id)}/start`,
          { method: "POST", timeoutMs: 60_000 });
        if (started.statusCode >= 400 && started.statusCode !== 304) {
          throw new Error(`Docker start for ${name} failed (${started.statusCode})`);
        }
      }
      delete record.containers[name];
      restored.push(name);
    } catch (error) {
      firstError ??= error; // keep the entry; a later verified refresh retries
    }
  }
  await writeFenceRecord(recordPath, record);
  if (firstError) throw firstError;
  return { restored, dropped };
}

export type HaRuntimeOptions = {
  verifyOwnership?: (state: ClusterState) => Promise<boolean>;
  /** Injectable for tests; default to the Docker fencing functions. */
  fenceWorkloads?: () => Promise<unknown>;
  restoreWorkloads?: () => Promise<unknown>;
};

/** Enforce restart-policy fencing for the freshly computed disposition.
 * Immediate on action change (boot, role loss, verification), then
 * re-checked at most every 30s so a daemon-only restart that resurrects
 * containers on a standby is re-fenced without hammering Docker on every
 * 5s refresh. Failures are logged and retried on the next refresh;
 * shared writes stay blocked by the disposition either way. */
async function enforceRestartFence(
  action: RestartFenceAction, version: number, options?: HaRuntimeOptions,
): Promise<void> {
  if (action === "none" || version !== store.refreshVersion) return;
  // Quiesce holds the fence during capture: a verified primary must not
  // restore restart policies mid-copy, or a daemon reboot resurrects apps
  // while their data is being read. Resume/activation releases the hold.
  if (action === "restore" && store.fenceHeld) return;
  const now = Date.now();
  if (store.fenceAction === action && now - (store.fenceAttemptAt ?? 0) < 30_000) return;
  if (store.fenceInFlight) return store.fenceInFlight;
  store.fenceAction = action;
  store.fenceAttemptAt = now;
  const run = (async () => {
    try {
      if (action === "fence") {
        await (options?.fenceWorkloads ?? (() => fenceProtectedWorkloads()))();
      } else {
        await (options?.restoreWorkloads ??
          (() => restoreProtectedWorkloadRestartPolicies({ startWasRunning: true })))();
      }
    } catch (error) {
      console.error(`[ha] restart-policy ${action} failed; will retry:`, error);
      store.fenceAttemptAt = Date.now() - 25_000;
    } finally {
      store.fenceInFlight = null;
    }
  })();
  store.fenceInFlight = run;
  return run;
}

/** Hold/release restart-policy restore around quiesced capture. */
export function noteWorkloadFenceHeld(held: boolean): void {
  store.fenceHeld = held;
}

export async function refreshHaRuntime(options?: HaRuntimeOptions): Promise<HaStatus> {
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
  const published = publish({ status, state, ownershipVerified: decision.ownershipVerified, refreshedAtMs: Date.now() });
  // Enrolled = membership in durable state or an enrollment marker (even a
  // mismatched/damaged one). Fresh standalone nodes keep their containers.
  const enrolled = Boolean(state?.membership) || rawMarker !== null;
  await enforceRestartFence(restartFenceAction({
    enrolled, sharedWrites: published.sharedWrites, reason: published.reason,
  }), version, options);
  return published;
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
    const status = store.cached?.status;
    const role = status?.role ?? null;
    // The saved peer is the main computer only when this computer is the
    // backup (or paused after switching away from it).
    const peerHost = role === "standby" || role === "quarantined" ? savedPeerHost() : null;
    throw new HaRoleError(status?.reason ?? "not-initialized", { role, peerHost });
  }
}

/** Refresh configured HA installations, including disabled but enrolled nodes. */
export async function startHaRuntime(options?: HaRuntimeOptions): Promise<HaStatus> {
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
  store.fenceAction = null;
  store.fenceAttemptAt = 0;
  store.fenceInFlight = null;
  store.fenceHeld = false;
}
