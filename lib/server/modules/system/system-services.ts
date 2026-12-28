import "server-only";

import { serverEnv } from "@/lib/server/env";
import { isContainerRuntime } from "@/lib/server/modules/system/update-service";
import { changeSystemService, inspectSystemService, listServiceUnitFiles, listSystemServices, readSystemServiceJournal } from "@/lib/server/platform/service-inspection";
import { SERVICE_ACTIONS, type HostServiceActionRequest, type HostServiceDetail, type HostServiceLogs, type HostServicesSnapshot, type ServiceAction } from "@/lib/shared/contracts/system-services";
import { isLiteralService, parseServiceJournal, parseServiceList, parseServiceProperties, SERVICE_LOG_LIMIT } from "@/lib/server/modules/system/system-service-parser";

export class HostServiceError extends Error {
  constructor(message: string, readonly code: string, readonly statusCode: number) { super(message); }
}

function unavailableReason(): HostServicesSnapshot["reason"] {
  if (serverEnv.DEMO_MODE) return "demo";
  if (process.platform !== "linux") return "unsupported";
  if (isContainerRuntime()) return "container";
  return null;
}

// An explicit, host-side allowlist is required. Common core services are
// additionally protected, even if a name was accidentally included. This is
// defense in depth, not a dependency safety analysis: systemd can propagate jobs.
function protectedUnit(unit: string) {
  return /^(?:homeio|home-server|systemd|dbus|docker|containerd|ssh|sshd|tailscale|tailscaled|cloudflared|networkmanager|networking|network|wpa_supplicant|ufw|firewalld|nftables|iptables|fail2ban|postgresql|postgres|nginx|apache2|httpd|libvirtd|virtqemud|udev|cron|crond|polkit|user|user-runtime-dir|getty|serial-getty|sssd|accounts-daemon|smbd|nmbd|samba|rsyslog|auditd|multipathd|lvm2)(?:[.@-]|$)/i.test(unit);
}

function configured(unit: string) {
  return !protectedUnit(unit) && (serverEnv.HOMEIO_MANAGED_SYSTEM_SERVICES ?? "").split(",").map((name) => name.trim()).includes(unit);
}

function requireSupported() {
  if (unavailableReason()) throw new HostServiceError("Host services are unavailable on this installation.", "services_unavailable", 503);
}

function requireUnit(unit: unknown): asserts unit is string {
  if (!isLiteralService(unit)) throw new HostServiceError("Choose a valid literal service unit.", "invalid_service", 400);
}

let readers = 0;
async function readBounded<T>(action: () => Promise<T>): Promise<T> {
  if (readers >= 4) throw new HostServiceError("Too many service queries. Try again shortly.", "services_busy", 429);
  readers++;
  try { return await action(); } finally { readers--; }
}

async function inventory(): Promise<HostServicesSnapshot> {
  const checkedAt = new Date().toISOString();
  const reason = unavailableReason();
  if (reason) return { status: "unavailable", reason, services: [], checkedAt };
  return readBounded(async () => {
    try {
      const units = await listSystemServices();
      const files = await listServiceUnitFiles().catch(() => null);
      const parsed = parseServiceList(units.stdout, files?.stdout ?? "");
      if (parsed.partial && parsed.rows.length === 0) return { status: "unavailable", reason: "systemd_unavailable", services: [], checkedAt };
      const partial = parsed.partial || !files || Boolean(units.stderr.trim() || files.stderr.trim());
      return {
        status: partial ? "partial" : "available", reason: partial ? "incomplete" : null,
        checkedAt,
        services: parsed.rows.map((row) => ({ ...row, management: configured(row.unit) ? "permitted" : "read-only" })),
      };
    } catch {
      return { status: "unavailable", reason: "systemd_unavailable", services: [], checkedAt };
    }
  });
}

let pending: Promise<HostServicesSnapshot> | null = null;
export function getHostServices(): Promise<HostServicesSnapshot> {
  pending ??= inventory().finally(() => { pending = null; });
  return pending;
}

function allowedActions(props: NonNullable<ReturnType<typeof parseServiceProperties>>): ServiceAction[] {
  // Require the canonical name and all aliases to be recognizable, and never
  // mutate a protected alias. This also prevents alias-based allowlist bypass.
  if (!configured(props.unit) || !props.names.includes(props.unit) ||
      props.names.some((name) => !isLiteralService(name) || protectedUnit(name)) ||
      props.loadState !== "loaded" || !props.startup || !["enabled", "enabled-runtime", "disabled", "static", "indirect"].includes(props.startup)) return [];
  if (props.activeState === "active") {
    return [...(props.canStart && props.canStop ? ["restart" as const] : []), ...(props.canStop ? ["stop" as const] : [])];
  }
  if (["inactive", "failed"].includes(props.activeState) && props.canStart) return ["start"];
  return [];
}

async function inspect(unit: string): Promise<HostServiceDetail> {
  let result;
  try { result = await inspectSystemService(unit); }
  catch { throw new HostServiceError("Could not read this service.", "service_unavailable", 503); }
  const props = parseServiceProperties(result.stdout);
  if (!props || props.unit !== unit || props.loadState === "not-found") {
    throw new HostServiceError("The service is no longer available or is not a canonical unit.", "service_not_found", 404);
  }
  const { names: _names, canStart: _start, canStop: _stop, ...detail } = props;
  const permitted = configured(unit) && props.names.includes(unit) && !props.names.some((name) => !isLiteralService(name) || protectedUnit(name));
  return { ...detail, management: permitted ? "permitted" : "read-only", allowedActions: result.stderr.trim() ? [] : allowedActions(props) };
}

export async function getHostService(unit: string): Promise<HostServiceDetail> {
  requireSupported();
  requireUnit(unit);
  return readBounded(() => inspect(unit));
}

export async function getHostServiceLogs(unit: string): Promise<HostServiceLogs> {
  requireSupported();
  requireUnit(unit);
  return readBounded(async () => {
    await inspect(unit);
    try {
      const result = await readSystemServiceJournal(unit, SERVICE_LOG_LIMIT);
      const parsed = parseServiceJournal(result.stdout);
      if (result.stderr.trim()) parsed.status = parsed.entries.length ? "partial" : "unavailable";
      return parsed;
    } catch {
      return { status: "unavailable", entries: [], limit: SERVICE_LOG_LIMIT };
    }
  });
}

let changing = false;
export async function performHostServiceAction(input: HostServiceActionRequest): Promise<{ accepted: true }> {
  requireSupported();
  requireUnit(input.unit);
  if (!SERVICE_ACTIONS.includes(input.action) || input.confirmed !== true) {
    throw new HostServiceError("Choose and confirm a supported service action.", "invalid_action", 400);
  }
  if (!configured(input.unit)) throw new HostServiceError("This service is read-only.", "service_protected", 403);
  if (changing) throw new HostServiceError("Another service action is in progress.", "services_busy", 409);
  changing = true;
  try {
    // Re-read the service immediately before the operation; don't trust the UI.
    const detail = await getHostService(input.unit);
    if (!detail.allowedActions.includes(input.action)) throw new HostServiceError("This action is not allowed for the current service state.", "service_action_not_allowed", 409);
    try { await changeSystemService(input.unit, input.action); }
    catch { throw new HostServiceError("The service action could not be confirmed. Refresh before retrying.", "service_action_failed", 503); }
    return { accepted: true };
  } finally { changing = false; }
}
