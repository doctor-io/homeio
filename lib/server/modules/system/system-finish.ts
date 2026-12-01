import "server-only";

import path from "node:path";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { logServerAction } from "@/lib/server/logging/logger";
import * as systemd from "@/lib/server/platform/systemd";
import { isContainerRuntime } from "@/lib/server/modules/system/update-service";
import type { SystemFinishState } from "@/lib/shared/contracts/onboarding";

/**
 * An update run by an older updater (1.x runs its own copy of update.sh) brings
 * the new code but not the new system part: nginx settings, units, packages.
 * update.sh records the version whose system part is in place; when it is not
 * this version, Homeio runs `update.sh --system-only` once, in the background.
 */
const VERSION_FILE = process.env.HOMEIO_SYSTEM_VERSION_FILE ?? "/var/lib/home-server/system-version";
// One try per version: a run that fails is not started again at every restart.
const ATTEMPT_FILE = `${VERSION_FILE}.attempt`;
const UNIT = "homeio-system-finish";
const LOG_PATH = process.env.HOMEIO_UPDATE_LOG_PATH ?? "/var/log/homeio-self-update.log";

type Facts = { container: boolean; scriptExists: boolean; marker: string | null; attempt: string | null; version: string };

/** What to do at start, from what is on disk. Pure, for the tests. */
export function decideSystemFinish(facts: Facts): "not_needed" | "done" | "start" | "failed" {
  if (facts.container || !facts.scriptExists || !facts.version) return "not_needed";
  if (facts.marker === facts.version) return "done";
  if (facts.attempt === facts.version) return "failed";
  return "start";
}

async function readTrimmed(file: string) {
  try {
    return (await readFile(file, "utf8")).trim() || null;
  } catch {
    return null;
  }
}

function scriptPath() {
  return path.join(process.cwd(), "scripts", "update.sh");
}

async function readFacts(): Promise<Facts> {
  return {
    container: isContainerRuntime(),
    scriptExists: existsSync(scriptPath()),
    marker: await readTrimmed(VERSION_FILE),
    attempt: await readTrimmed(ATTEMPT_FILE),
    version: process.env.NEXT_PUBLIC_APP_VERSION ?? "",
  };
}

async function isRunning() {
  try {
    return (await systemd.listUnits(`${UNIT}.service`, ["activating", "active"])).length > 0;
  } catch {
    return false;
  }
}

/** Called once at start. */
export async function finishSystemUpdateIfNeeded(): Promise<void> {
  const facts = await readFacts();
  if (decideSystemFinish(facts) !== "start" || (await isRunning())) return;

  await mkdir(path.dirname(ATTEMPT_FILE), { recursive: true });
  await writeFile(ATTEMPT_FILE, `${facts.version}\n`);
  logServerAction({
    layer: "service",
    action: "system.finish.start",
    status: "info",
    message: "Applying the system part of the update",
    meta: { from: facts.marker, to: facts.version },
  });
  await systemd.runDetachedCommand(`'${scriptPath()}' --system-only >> '${LOG_PATH}' 2>&1`, {
    unit: UNIT,
    flags: ["--quiet", "--collect"],
    properties: ["Type=exec"],
    env: { HOME: "/root", PATH: "/usr/local/go/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" },
  });
}

/** For the welcome card after an update: still going, done, or failed. */
export async function readSystemFinishState(): Promise<SystemFinishState> {
  if (await isRunning()) return "running";
  const decision = decideSystemFinish(await readFacts());
  return decision === "start" ? "running" : decision;
}
