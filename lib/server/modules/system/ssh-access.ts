import "server-only";

import { access, readFile, rm, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { getLocalTailscaleStatus } from "@/lib/server/modules/integrations/tailscale-status";
import { isContainerRuntime } from "@/lib/server/modules/system/update-service";
import * as ssh from "@/lib/server/platform/ssh";

/**
 * Settings › Advanced › "SSH on the tailnet only": a drop-in that refuses SSH
 * from any address outside Tailscale (and localhost). sshd keeps listening, so
 * open sessions and the console are untouched; turning it off removes the file.
 */

const DROP_IN = process.env.HOMEIO_SSH_DROP_IN ?? "/etc/ssh/sshd_config.d/homeio-tailnet-only.conf";
const MAIN = "/etc/ssh/sshd_config";

export const DROP_IN_TEXT = `# Written by Homeio (Settings › Advanced › SSH on the tailnet only).
# Refuses SSH from anywhere but Tailscale and this machine. Delete this file and
# reload ssh to undo by hand.
Match Address *,!100.64.0.0/10,!fd7a:115c:a1e0::/48,!127.0.0.1,!::1
    DenyUsers *
`;

export class SshAccessError extends Error {}

export type SshAccess = { available: boolean; reason: string | null; tailnetOnly: boolean };

async function exists(file: string) {
  return access(file, constants.F_OK).then(() => true, () => false);
}

export async function readSshAccess(): Promise<SshAccess> {
  if (isContainerRuntime()) return { available: false, reason: "Only on a server install, not in Docker", tailnetOnly: false };
  if (!(await exists(MAIN))) return { available: false, reason: "No SSH server on this machine", tailnetOnly: false };
  // The drop-in only counts if sshd reads the folder (Debian and Ubuntu do).
  const main = await readFile(MAIN, "utf8").catch(() => "");
  if (!/^\s*Include\s+\/etc\/ssh\/sshd_config\.d\/\*\.conf/m.test(main)) {
    return { available: false, reason: "This server’s SSH setup can’t be changed from Homeio", tailnetOnly: false };
  }
  return { available: true, reason: null, tailnetOnly: await exists(DROP_IN) };
}

export async function setTailnetOnly(on: boolean): Promise<SshAccess> {
  const state = await readSshAccess();
  if (!state.available) throw new SshAccessError(state.reason ?? "Not available here");
  if (on) {
    // Without Tailscale up, this would lock every remote way in.
    const tailscale = await getLocalTailscaleStatus().catch(() => null);
    if (!tailscale?.connected) throw new SshAccessError("Connect Tailscale first, or SSH would be closed to everyone");
    await writeFile(DROP_IN, DROP_IN_TEXT, { mode: 0o644 });
    try {
      await ssh.validate();
    } catch (error) {
      await rm(DROP_IN, { force: true });
      throw new SshAccessError(`sshd refused the change: ${error instanceof Error ? error.message : error}`);
    }
  } else {
    await rm(DROP_IN, { force: true });
  }
  await ssh.reload();
  return readSshAccess();
}
