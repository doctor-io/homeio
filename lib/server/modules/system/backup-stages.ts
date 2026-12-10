import "server-only";

import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { logServerAction } from "@/lib/server/logging/logger";
import { listInstalledStacksFromDb } from "@/lib/server/modules/apps/stacks-repository";
import * as backup from "@/lib/server/platform/backup";
import { compose } from "@/lib/server/platform/docker";
import { getHostname, getTimezone } from "@/lib/server/platform/host";
import { resolveStoreAppDataRoot } from "@/lib/server/storage/data-root";

/**
 * The parts of a backup that need care, staged into the work folder before the
 * main archive is written.
 *
 * Apps: an app's folder copied while its database writes is a copy that may
 * not open. Like Proxmox's stop mode, each running app is stopped while its own
 * folder is archived (seconds for most), then started again — one app at a
 * time, so the others keep running. Each lands as `apps/<id>.tar`, with
 * `apps/<id>.path` saying where it goes back.
 */
export async function stageApps(target: string): Promise<string[]> {
  const stacks = await listInstalledStacksFromDb().catch(() => []);
  const dirs: string[] = [];
  for (const stack of stacks) {
    if (stack.status !== "installed") continue;
    const dir = path.join(stack.appDataRoot ?? resolveStoreAppDataRoot(), stack.appId);
    if (!existsSync(dir) || !existsSync(stack.composePath)) continue;
    await mkdir(target, { recursive: true });
    const options = { composePath: stack.composePath, envPath: path.join(path.dirname(stack.composePath), ".env"), projectName: stack.stackName, cwd: path.dirname(stack.composePath), timeoutMs: 180_000 };
    const running = (await compose(options, ["ps", "-q", "--status", "running"]).catch(() => ({ stdout: "" }))).stdout.trim().length > 0;
    if (running) await compose(options, ["stop"]);
    try {
      await backup.createPlainArchive(path.join(target, `${stack.appId}.tar`), path.dirname(dir), path.basename(dir));
      await writeFile(path.join(target, `${stack.appId}.path`), dir);
      dirs.push(dir);
    } finally {
      if (running) {
        await compose(options, ["start"]).catch((error: unknown) =>
          logServerAction({ level: "error", layer: "system", action: "backup.app-restart", status: "error", message: error instanceof Error ? error.message : String(error), meta: { appId: stack.appId } }),
        );
      }
    }
  }
  return dirs;
}

/** The server's own name and clock, put back by the restore script. */
export async function stageHost(target: string) {
  await mkdir(target, { recursive: true });
  const [hostname, timezone] = await Promise.all([getHostname().catch(() => ""), getTimezone().catch(() => "")]);
  if (hostname) await writeFile(path.join(target, "hostname"), hostname);
  if (timezone) await writeFile(path.join(target, "timezone"), timezone);
}
