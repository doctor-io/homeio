import "server-only";

import { randomUUID } from "node:crypto";
import { exec, spawn } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { db } from "@/lib/server/db/drizzle";
import { scheduledTasks } from "@/lib/server/db/schema";
import type {
  CreateScheduledTaskInput,
  ScheduledTaskRecord,
  UpdateScheduledTaskInput,
} from "@/lib/shared/contracts/scheduled-tasks";
import { SHELL_COMMAND_ALLOWLIST } from "@/lib/shared/contracts/scheduled-tasks";
import { desc, eq, lte, and, isNotNull } from "drizzle-orm";
import { nextCronRun } from "@/lib/shared/cron";
import { createNotification } from "@/lib/server/modules/notifications/service";
import { runSystemBackupNow } from "@/lib/server/modules/system/backup-service";
import { findInstalledStackByAppId } from "@/lib/server/modules/apps/stacks-repository";
import { runComposeRestart, runComposePull } from "@/lib/server/modules/docker/compose-runner";
import { listInstalledStacksFromDb } from "@/lib/server/modules/apps/stacks-repository";

const execAsync = promisify(exec);

function toRecord(row: typeof scheduledTasks.$inferSelect): ScheduledTaskRecord {
  return {
    id: row.id,
    label: row.label,
    taskType: row.taskType as ScheduledTaskRecord["taskType"],
    taskConfig: row.taskConfig as ScheduledTaskRecord["taskConfig"],
    cronExpression: row.cronExpression,
    enabled: row.enabled,
    lastRunAt: row.lastRunAt?.toISOString() ?? null,
    lastRunStatus: row.lastRunStatus as ScheduledTaskRecord["lastRunStatus"],
    lastRunOutput: row.lastRunOutput,
    nextRunAt: row.nextRunAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listScheduledTasks(): Promise<ScheduledTaskRecord[]> {
  const rows = await db
    .select()
    .from(scheduledTasks)
    .orderBy(desc(scheduledTasks.createdAt));
  return rows.map(toRecord);
}

export async function getScheduledTask(id: string): Promise<ScheduledTaskRecord | null> {
  const rows = await db.select().from(scheduledTasks).where(eq(scheduledTasks.id, id)).limit(1);
  return rows[0] ? toRecord(rows[0]) : null;
}

export async function createScheduledTask(
  input: CreateScheduledTaskInput,
): Promise<ScheduledTaskRecord> {
  const id = randomUUID();
  const nextRunAt = nextCronRun(input.cronExpression, new Date());
  const [row] = await db
    .insert(scheduledTasks)
    .values({
      id,
      label: input.label,
      taskType: input.taskType,
      taskConfig: input.taskConfig,
      cronExpression: input.cronExpression,
      enabled: input.enabled ?? true,
      nextRunAt: nextRunAt ?? undefined,
    })
    .returning();
  if (!row) throw new Error("Scheduled task was not saved");
  return toRecord(row);
}

export async function updateScheduledTask(
  id: string,
  input: UpdateScheduledTaskInput,
): Promise<ScheduledTaskRecord | null> {
  const existing = await getScheduledTask(id);
  if (!existing) return null;

  const cronExpression = input.cronExpression ?? existing.cronExpression;
  const nextRunAt = nextCronRun(cronExpression, new Date());

  const [row] = await db
    .update(scheduledTasks)
    .set({
      ...(input.label !== undefined && { label: input.label }),
      ...(input.taskType !== undefined && { taskType: input.taskType }),
      ...(input.taskConfig !== undefined && { taskConfig: input.taskConfig }),
      ...(input.cronExpression !== undefined && { cronExpression: input.cronExpression }),
      ...(input.enabled !== undefined && { enabled: input.enabled }),
      nextRunAt: nextRunAt ?? undefined,
      updatedAt: new Date(),
    })
    .where(eq(scheduledTasks.id, id))
    .returning();

  return row ? toRecord(row) : null;
}

export async function deleteScheduledTask(id: string): Promise<void> {
  await db.delete(scheduledTasks).where(eq(scheduledTasks.id, id));
}

export async function getDueTasks(): Promise<ScheduledTaskRecord[]> {
  const now = new Date();
  const rows = await db
    .select()
    .from(scheduledTasks)
    .where(
      and(
        eq(scheduledTasks.enabled, true),
        isNotNull(scheduledTasks.nextRunAt),
        lte(scheduledTasks.nextRunAt, now),
      ),
    );
  return rows.map(toRecord);
}

const MAX_OUTPUT_BYTES = 1024 * 1024; // 1 MB stream cap

function runScript(script: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("bash", ["-c", script], {
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let output = "";
    let bytesSeen = 0;
    let capped = false;

    const onData = (chunk: Buffer) => {
      if (capped) return;
      bytesSeen += chunk.length;
      if (bytesSeen > MAX_OUTPUT_BYTES) {
        capped = true;
        output += "\n[output truncated]";
        return;
      }
      output += chunk.toString();
    };

    child.stdout.on("data", onData);
    child.stderr.on("data", onData);

    const timer = setTimeout(() => {
      try {
        // Kill the entire process group
        process.kill(-(child.pid!), "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
      reject(new Error(`Script timed out after ${timeoutMs / 1000}s`));
    }, timeoutMs);

    child.on("close", (code) => {
      clearTimeout(timer);
      const result = output.trim().slice(0, 2000);
      if (code === 0) {
        resolve(result);
      } else {
        reject(new Error(result || `Script exited with code ${code}`));
      }
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

/**
 * Next runs saved by a version that misread ranges and steps: "1-5" waited for
 * Monday and "*\/15" never came. Brought forward where they should be sooner.
 */
export async function refreshNextRuns() {
  for (const task of await listScheduledTasks()) {
    const next = nextCronRun(task.cronExpression, new Date());
    if (!next || (task.nextRunAt && new Date(task.nextRunAt) <= next)) continue;
    await db.update(scheduledTasks).set({ nextRunAt: next }).where(eq(scheduledTasks.id, task.id));
  }
}

// On globalThis: the runner and the "Run now" route may each load their own copy of this module.
const shared = globalThis as { __homeioRunningTasks?: Set<string> };
const runningTasks = (shared.__homeioRunningTasks ??= new Set());

/** Runs a task, unless it is still running: a backup longer than a minute was started again every minute. */
export async function runScheduledTask(id: string): Promise<void> {
  if (runningTasks.has(id)) return;
  runningTasks.add(id);
  try {
    await runTask(id);
  } finally {
    runningTasks.delete(id);
  }
}

async function runTask(id: string): Promise<void> {
  const task = await getScheduledTask(id);
  if (!task) return;

  // Before running, so a task that restarts the server is not due again when it comes back, forever.
  await db
    .update(scheduledTasks)
    .set({ nextRunAt: nextCronRun(task.cronExpression, new Date()) })
    .where(eq(scheduledTasks.id, id));

  let status: "success" | "error" = "success";
  let output = "";

  try {
    if (task.taskConfig.type === "shell") {
      const command = task.taskConfig.command;
      const allowed = (SHELL_COMMAND_ALLOWLIST as readonly string[]).includes(command);
      if (!allowed) throw new Error(`Command not allowed: ${command}`);
      const result = await execAsync(command, { timeout: 30_000, maxBuffer: 1024 * 1024 });
      output = (result.stdout + result.stderr).trim().slice(0, 2000);
    } else if (task.taskConfig.type === "script") {
      output = await runScript(task.taskConfig.script, 120_000);
    } else if (task.taskConfig.type === "restart-app") {
      const stack = await findInstalledStackByAppId(task.taskConfig.appId);
      if (!stack) throw new Error(`App not found: ${task.taskConfig.appId}`);
      await runComposeRestart({
        composePath: stack.composePath,
        envPath: path.join(path.dirname(stack.composePath), ".env"),
        stackName: stack.stackName,
      });
      output = `Restarted ${task.taskConfig.appName}`;
    } else if (task.taskConfig.type === "backup") {
      await runSystemBackupNow();
      output = "Backup completed";
    } else if (task.taskConfig.type === "pull-images") {
      const stacks = await listInstalledStacksFromDb();
      for (const stack of stacks) {
        if (!stack.composePath) continue;
        await runComposePull({
          composePath: stack.composePath,
          envPath: path.join(path.dirname(stack.composePath), ".env"),
          stackName: stack.stackName,
        }).catch(() => undefined);
      }
      output = `Pulled images for ${stacks.length} stacks`;
    }
  } catch (err) {
    status = "error";
    const rawMessage = err instanceof Error ? err.message : String(err);
    // Strip any embedded command text from exec errors to avoid leaking script content
    output = rawMessage.replace(/Command failed:[^\n]*\n?/, "").trim().slice(0, 500) || "Task failed";

    createNotification({
      title: `Scheduled task failed: ${task.label}`,
      body: output.slice(0, 300),
      kind: "error",
      category: "maintenance",
    }).catch(() => undefined);
  }

  const nextRunAt = nextCronRun(task.cronExpression, new Date());
  await db
    .update(scheduledTasks)
    .set({
      lastRunAt: new Date(),
      lastRunStatus: status,
      lastRunOutput: output,
      nextRunAt,
      updatedAt: new Date(),
    })
    .where(eq(scheduledTasks.id, id));
}
