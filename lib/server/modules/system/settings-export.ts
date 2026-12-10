import "server-only";

import { createCipheriv, createDecipheriv, randomBytes, randomUUID, scryptSync } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/lib/server/db/drizzle";
import { appStacks, scheduledTasks, settings, users } from "@/lib/server/db/schema";
import { decryptSecret, encryptSecret } from "@/lib/server/modules/files/secrets";
import { resolveStoreStacksRoot } from "@/lib/server/storage/data-root";

/**
 * "Export settings": one file to keep, or to set up another server the same way.
 * It holds settings and tasks, apps (their rows, compose files and .env, not
 * their data), users (password hashes, two-factor) and, only if asked,
 * integrations with their keys decrypted. The whole file is encrypted with the
 * owner's password, so keys can travel to a server with a different secret key.
 *
 * Import adds what is missing and never overwrites: an existing user, app or
 * task of the same name stays as it is; settings and integrations are replaced.
 * Imported apps are not started.
 *
 * File: "HOMEIO1" · salt (16) · iv (12) · AES-256-GCM(JSON) · tag (16).
 */

export type ExportPart = "settings" | "apps" | "users" | "integrations";
export const EXPORT_PARTS: ExportPart[] = ["settings", "apps", "users", "integrations"];

export class SettingsExportError extends Error {}

type Row = Record<string, unknown>;
type Payload = { format: "homeio-settings"; version: 1; exportedAt: string; hostname: string; parts: Partial<Record<ExportPart, unknown>> };

const MAGIC = Buffer.from("HOMEIO1");
const INTEGRATION = /^(tailscale|cloudflare|google|push|smtp|webhooks|offsite)/;
const SECRET_PART = /(Ciphertext|Iv|Tag|Secret)$/;
const SKIP = new Set(["id", "updatedAt", "onboardingState", "onboardingStep", "onboardingCompletedAt", "telemetryInstanceId"]);

export function seal(json: string, password: string) {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", scryptSync(password, salt, 32), iv);
  const data = Buffer.concat([cipher.update(json, "utf8"), cipher.final()]);
  return Buffer.concat([MAGIC, salt, iv, data, cipher.getAuthTag()]);
}

export function unseal(file: Buffer, password: string) {
  if (file.length < 51 || !file.subarray(0, 7).equals(MAGIC)) throw new SettingsExportError("That is not a Homeio settings file");
  const decipher = createDecipheriv("aes-256-gcm", scryptSync(password, file.subarray(7, 23), 32), file.subarray(23, 35));
  decipher.setAuthTag(file.subarray(file.length - 16));
  try {
    return Buffer.concat([decipher.update(file.subarray(35, file.length - 16)), decipher.final()]).toString("utf8");
  } catch {
    throw new SettingsExportError("Wrong password, or the file is damaged");
  }
}

/** ISO strings back into Dates for timestamp columns (every one of them ends in "At"). */
function revive(row: Row): Row {
  return Object.fromEntries(Object.entries(row).map(([k, v]) => [k, k.endsWith("At") && typeof v === "string" ? new Date(v) : v]));
}

async function settingsRow(): Promise<Row> {
  const [row] = await db.select().from(settings).where(eq(settings.id, "singleton")).limit(1);
  return (row ?? {}) as Row;
}

function integrationSecrets(row: Row) {
  const secrets: Record<string, string> = {};
  for (const [key, value] of Object.entries(row)) {
    if (!INTEGRATION.test(key) || typeof value !== "string" || !value) continue;
    try {
      if (key.endsWith("Ciphertext")) {
        const base = key.slice(0, -"Ciphertext".length);
        secrets[base] = decryptSecret({ ciphertext: value, iv: String(row[`${base}Iv`]), tag: String(row[`${base}Tag`]) });
      } else if (key.endsWith("Secret")) {
        secrets[key] = decryptSecret(JSON.parse(value));
      }
    } catch {
      // A key this server can no longer read is left out rather than exported broken.
    }
  }
  return secrets;
}

export async function buildExport(parts: ExportPart[], password: string): Promise<{ name: string; file: Buffer }> {
  if (password.length < 8) throw new SettingsExportError("Use a password of at least 8 characters");
  const chosen = EXPORT_PARTS.filter((part) => parts.includes(part));
  if (chosen.length === 0) throw new SettingsExportError("Pick at least one thing to export");
  const row = await settingsRow();
  const payload: Payload = { format: "homeio-settings", version: 1, exportedAt: new Date().toISOString(), hostname: os.hostname(), parts: {} };

  if (chosen.includes("settings")) {
    payload.parts.settings = {
      row: Object.fromEntries(Object.entries(row).filter(([k]) => !SKIP.has(k) && !INTEGRATION.test(k) && !SECRET_PART.test(k))),
      tasks: await db.select().from(scheduledTasks),
    };
  }
  if (chosen.includes("integrations")) {
    payload.parts.integrations = {
      plain: Object.fromEntries(Object.entries(row).filter(([k]) => INTEGRATION.test(k) && !SECRET_PART.test(k))),
      secrets: integrationSecrets(row),
    };
  }
  if (chosen.includes("users")) payload.parts.users = await db.select().from(users);
  if (chosen.includes("apps")) {
    const stacks = await db.select().from(appStacks);
    payload.parts.apps = await Promise.all(
      stacks.map(async (stack) => ({
        row: stack,
        compose: await readFile(stack.composePath, "utf8").catch(() => null),
        env: await readFile(path.join(path.dirname(stack.composePath), ".env"), "utf8").catch(() => null),
      })),
    );
  }

  const day = payload.exportedAt.slice(0, 10);
  return { name: `homeio-settings-${day}.homeio`, file: seal(JSON.stringify(payload), password) };
}

export type ImportSummary = { settings: boolean; integrations: boolean; users: number; apps: number; tasks: number };

export async function applyImport(file: Buffer, password: string): Promise<ImportSummary> {
  const payload = JSON.parse(unseal(file, password)) as Payload;
  if (payload.format !== "homeio-settings" || payload.version !== 1) throw new SettingsExportError("This file comes from a newer Homeio");
  const summary: ImportSummary = { settings: false, integrations: false, users: 0, apps: 0, tasks: 0 };
  const columns = new Set(Object.keys(settings));
  const update: Row = {};

  const s = payload.parts.settings as { row: Row; tasks: Row[] } | undefined;
  if (s) {
    for (const [k, v] of Object.entries(revive(s.row))) if (columns.has(k) && !SKIP.has(k)) update[k] = v;
    const existing = new Set((await db.select({ label: scheduledTasks.label }).from(scheduledTasks)).map((t) => t.label));
    for (const task of s.tasks) {
      if (existing.has(String(task.label))) continue;
      await db.insert(scheduledTasks).values({ ...(revive(task) as typeof scheduledTasks.$inferInsert), id: randomUUID(), lastRunAt: null, lastRunStatus: null, lastRunOutput: null });
      summary.tasks += 1;
    }
    summary.settings = true;
  }

  const i = payload.parts.integrations as { plain: Row; secrets: Record<string, string> } | undefined;
  if (i) {
    for (const [k, v] of Object.entries(i.plain)) if (columns.has(k)) update[k] = v;
    for (const [base, plain] of Object.entries(i.secrets)) {
      if (base.endsWith("Secret") && columns.has(base)) update[base] = JSON.stringify(encryptSecret(plain));
      else if (columns.has(`${base}Ciphertext`)) {
        const sealed = encryptSecret(plain);
        Object.assign(update, { [`${base}Ciphertext`]: sealed.ciphertext, [`${base}Iv`]: sealed.iv, [`${base}Tag`]: sealed.tag });
      }
    }
    summary.integrations = true;
  }

  if (Object.keys(update).length) {
    await db
      .insert(settings)
      .values({ id: "singleton", ...update } as typeof settings.$inferInsert)
      .onConflictDoUpdate({ target: settings.id, set: { ...update, updatedAt: new Date() } });
  }

  for (const user of (payload.parts.users as Row[] | undefined) ?? []) {
    const taken = await db.select({ id: users.id }).from(users).where(eq(users.username, String(user.username))).limit(1);
    if (taken.length) continue;
    await db.insert(users).values({ ...(revive(user) as typeof users.$inferInsert), id: randomUUID() });
    summary.users += 1;
  }

  const stacksRoot = resolveStoreStacksRoot();
  for (const app of (payload.parts.apps as { row: Row; compose: string | null; env: string | null }[] | undefined) ?? []) {
    const appId = String(app.row.appId);
    if (!app.compose || !/^[a-z0-9][a-z0-9._-]*$/i.test(appId)) continue;
    if ((await db.select({ id: appStacks.appId }).from(appStacks).where(eq(appStacks.appId, appId)).limit(1)).length) continue;
    const dir = path.join(stacksRoot, path.basename(path.dirname(String(app.row.composePath))) || appId);
    if (!dir.startsWith(stacksRoot + path.sep)) continue;
    await mkdir(dir, { recursive: true });
    const composePath = path.join(dir, path.basename(String(app.row.composePath)) || "docker-compose.yml");
    await writeFile(composePath, app.compose, { mode: 0o600 });
    if (app.env) await writeFile(path.join(dir, ".env"), app.env, { mode: 0o600 });
    await db.insert(appStacks).values({ ...(revive(app.row) as typeof appStacks.$inferInsert), composePath, status: "stopped", appDataRoot: null });
    summary.apps += 1;
  }
  return summary;
}
