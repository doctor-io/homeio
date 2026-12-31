import "server-only";

import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/server/db/drizzle";
import { settings } from "@/lib/server/db/schema";
import { logServerAction } from "@/lib/server/logging/logger";
import { getStoreOperation } from "@/lib/server/modules/apps/operations";
import { createNotification } from "@/lib/server/modules/notifications/service";
import { checkAllAppsForUpdates, startAppLifecycleAction } from "@/lib/server/modules/store/service";
import { getSystemBackupSettings } from "@/lib/server/modules/system/backup-service";
import { HaRoleError } from "@/lib/server/modules/ha/runtime";

// Settings › Updates › "Install app updates by themselves": at night, after
// the backup, one app at a time, then one notification saying what happened.

const CHECK_EVERY_MS = 10 * 60_000;
const OPERATION_POLL_MS = 5_000;
// Outlasts the longest image download (2 h), or an update still running is reported as failed.
const OPERATION_TIMEOUT_MS = 130 * 60_000;
const DEFAULT_HOUR = 4;

let started = false;
let lastRunDay: string | null = null;

export async function readAppsAutoUpdate(): Promise<boolean> {
  const [row] = await db
    .select({ appsAutoUpdate: settings.appsAutoUpdate })
    .from(settings)
    .where(eq(settings.id, "singleton"))
    .limit(1);
  return row?.appsAutoUpdate ?? false;
}

export async function writeAppsAutoUpdate(enabled: boolean): Promise<void> {
  await db.execute(sql`
    INSERT INTO settings (id, appearance_json, apps_auto_update, updated_at)
    VALUES ('singleton', '{}', ${enabled}, NOW())
    ON CONFLICT (id) DO UPDATE SET apps_auto_update = ${enabled}, updated_at = NOW()
  `);
}

/** The hour after the scheduled backup, or 04:00 when there is none. */
export function autoUpdateHour(backup: { enabled: boolean; time: string }) {
  const hour = Number(backup.time.split(":")[0]);
  return backup.enabled && Number.isInteger(hour) ? (hour + 1) % 24 : DEFAULT_HOUR;
}

async function waitForOperation(operationId: string) {
  const deadline = Date.now() + OPERATION_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const operation = await getStoreOperation(operationId);
    if (operation && (operation.status === "success" || operation.status === "error")) return operation.status;
    await new Promise((resolve) => setTimeout(resolve, OPERATION_POLL_MS));
  }
  return "error" as const;
}

/** Updates every app that has an update, one after the other; a new major version waits for the person. */
export async function runAppAutoUpdate() {
  let results;
  try {
    results = await checkAllAppsForUpdates();
  } catch (error) {
    // Backup computer: nightly updates run on the main computer only.
    if (error instanceof HaRoleError) return { updated: [] as string[], failed: [] as string[] };
    throw error;
  }
  const due = results.filter((result) => result.updateAvailable && !result.majorUpdate).map((result) => result.appId);
  if (due.length === 0) return { updated: [] as string[], failed: [] as string[] };

  const updated: string[] = [];
  const failed: string[] = [];
  for (const appId of due) {
    try {
      const { operationId } = await startAppLifecycleAction({ appId, action: "update" });
      ((await waitForOperation(operationId)) === "success" ? updated : failed).push(appId);
    } catch {
      failed.push(appId);
    }
  }

  await createNotification({
    title: failed.length ? "Some app updates failed" : "Apps updated overnight",
    body: [
      updated.length ? `Updated: ${updated.join(", ")}.` : null,
      failed.length ? `Could not update: ${failed.join(", ")}. They keep running on their current version.` : null,
    ]
      .filter(Boolean)
      .join(" "),
    kind: failed.length ? "error" : "success",
    category: "maintenance",
  }).catch(() => undefined);
  return { updated, failed };
}

export function startAppAutoUpdater() {
  if (started) return;
  started = true;
  // ponytail: checked every 10 minutes, in memory; a restart during that hour can run it twice, which is harmless.
  setInterval(() => {
    void (async () => {
      const now = new Date();
      const today = now.toDateString();
      if (lastRunDay === today || !(await readAppsAutoUpdate())) return;
      if (now.getHours() !== autoUpdateHour(await getSystemBackupSettings())) return;
      lastRunDay = today;
      await runAppAutoUpdate();
    })().catch((error) =>
      logServerAction({
        level: "error",
        layer: "service",
        action: "apps.auto-update",
        status: "error",
        message: "Nightly app updates failed",
        error,
      }),
    );
  }, CHECK_EVERY_MS).unref();
}
