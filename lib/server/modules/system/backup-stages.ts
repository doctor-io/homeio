import "server-only";

import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { logServerAction } from "@/lib/server/logging/logger";
import { withAppHeld } from "@/lib/server/modules/apps/operations";
import { listInstalledStacksFromDb } from "@/lib/server/modules/apps/stacks-repository";
import * as backup from "@/lib/server/platform/backup";
import { compose } from "@/lib/server/platform/docker";
import { createNotification } from "@/lib/server/modules/notifications/service";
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
 *
 * `stoppedFile` names the app that is stopped right now. Docker does not bring
 * a stopped app back after a power cut, so the next start reads it.
 */
export async function stageApps(target: string, stoppedFile: string): Promise<string[]> {
  const stacks = await listInstalledStacksFromDb().catch(() => []);
  const dirs: string[] = [];
  for (const stack of stacks) {
    if (stack.status !== "installed") continue;
    await withAppHeld(stack.appId, async () => {
      const dir = path.join(stack.appDataRoot ?? resolveStoreAppDataRoot(), stack.appId);
      if (!existsSync(dir) || !existsSync(stack.composePath)) return;
      await mkdir(target, { recursive: true });
      const options = { composePath: stack.composePath, envPath: path.join(path.dirname(stack.composePath), ".env"), projectName: stack.stackName, cwd: path.dirname(stack.composePath), timeoutMs: 180_000 };
      const running = (await compose(options, ["ps", "-q", "--status", "running"]).catch(() => ({ stdout: "" }))).stdout.trim().length > 0;
      try {
        if (running) {
          await writeFile(stoppedFile, JSON.stringify({ appId: stack.appId, options }), { flush: true });
          await compose(options, ["stop"]);
        }
        await backup.createPlainArchive(path.join(target, `${stack.appId}.tar`), path.dirname(dir), path.basename(dir));
        await writeFile(path.join(target, `${stack.appId}.path`), dir);
        dirs.push(dir);
      } finally {
        if (running) {
          await compose(options, ["start"]).catch((error: unknown) =>
            logServerAction({ level: "error", layer: "system", action: "backup.app-restart", status: "error", message: error instanceof Error ? error.message : String(error), meta: { appId: stack.appId } }),
          );
          await rm(stoppedFile, { force: true }).catch(() => undefined);
        }
      }
    });
  }
  return dirs;
}

/** Starts again the app a cut-off backup left stopped. Docker may still be starting itself, hence the tries. */
export async function startAppLeftStopped(stoppedFile: string, { tries = 10, waitMs = 15_000 } = {}) {
  const raw = await readFile(stoppedFile, "utf8").catch(() => null);
  if (raw === null) return;
  let left: { appId: string; options: Parameters<typeof compose>[0] } | null = null;
  try {
    left = JSON.parse(raw);
  } catch {
    // Cut while it was being written: the app was not stopped yet.
  }
  for (let attempt = 1; left && existsSync(left.options.composePath); attempt += 1) {
    try {
      await compose(left.options, ["start"]);
      break;
    } catch (error) {
      if (attempt < tries) {
        await new Promise((resolve) => setTimeout(resolve, waitMs));
        continue;
      }
      logServerAction({ level: "error", layer: "system", action: "backup.app-restart", status: "error", message: `${left.appId} is still stopped after a backup that was cut off`, error });
      await createNotification({
        title: `${left.appId} is stopped`,
        body: "It was stopped for a backup that was cut off, and could not be started again. Start it from the app's page.",
        kind: "error",
        category: "maintenance",
      }).catch(() => undefined);
      break;
    }
  }
  await rm(stoppedFile, { force: true });
}

/** The server's own name and clock, put back by the restore script. */
export async function stageHost(target: string) {
  await mkdir(target, { recursive: true });
  const [hostname, timezone] = await Promise.all([getHostname().catch(() => ""), getTimezone().catch(() => "")]);
  if (hostname) await writeFile(path.join(target, "hostname"), hostname);
  if (timezone) await writeFile(path.join(target, "timezone"), timezone);
}
