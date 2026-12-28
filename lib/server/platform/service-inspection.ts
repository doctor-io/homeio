import "server-only";

import { run } from "@/lib/server/platform/process";
import type { ServiceAction } from "@/lib/shared/contracts/system-services";

// Predictable, uncoloured output across supported Linux distributions.
function outputEnv() {
  return { ...process.env, LC_ALL: "C", TZ: "UTC", SYSTEMD_COLORS: "0", SYSTEMD_URLIFY: "0" };
}

const readOptions = () => ({ timeoutMs: 8_000, maxBuffer: 512 * 1024, env: outputEnv() });

export function listSystemServices() {
  const args = ["list-units", "--type=service", "--all", "--plain", "--full", "--no-legend", "--no-pager", "--no-ask-password"];
  return run("systemctl", args, { ...readOptions(), loggableArgs: args });
}

export function listServiceUnitFiles() {
  const args = ["list-unit-files", "--type=service", "--full", "--no-legend", "--no-pager", "--no-ask-password"];
  return run("systemctl", args, { ...readOptions(), loggableArgs: args });
}

export function inspectSystemService(unit: string) {
  const properties = "Id,Names,Description,LoadState,ActiveState,SubState,UnitFileState,MainPID,ActiveEnterTimestamp,CanStart,CanStop,RefuseManualStart,RefuseManualStop";
  const args = ["show", "--no-pager", "--no-ask-password", `--property=${properties}`, "--", unit];
  return run("systemctl", args, { ...readOptions(), loggableArgs: args.slice(0, -1) });
}

export function readSystemServiceJournal(unit: string, limit: number) {
  const args = ["--system", "--no-pager", "--output=json", "--output-fields=MESSAGE,__REALTIME_TIMESTAMP", `--lines=${limit}`, "--unit", unit];
  return run("journalctl", args, { ...readOptions(), loggableArgs: args.slice(0, -1) });
}

export function changeSystemService(unit: string, action: ServiceAction) {
  // No shell, glob, implicit authentication, or replacement of pending jobs.
  const args = [action, "--no-pager", "--no-ask-password", "--job-mode=fail", "--", unit];
  return run("systemctl", args, { timeoutMs: 30_000, maxBuffer: 64 * 1024, env: outputEnv(), loggableArgs: args.slice(0, -1) });
}
