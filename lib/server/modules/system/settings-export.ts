import "server-only";

import { createCipheriv, createDecipheriv, randomBytes, randomUUID, scryptSync } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/lib/server/db/drizzle";
import { appStacks, customStoreApps, scheduledTasks, settings, users } from "@/lib/server/db/schema";
import * as totp from "@/lib/server/modules/auth/totp-crypto";
import { logServerAction } from "@/lib/server/logging/logger";
import { decryptSecret, encryptSecret } from "@/lib/server/modules/files/secrets";
import { openSecret, sealSecret } from "@/lib/server/modules/system/settings-store";
import { resolveStoreStacksRoot } from "@/lib/server/storage/data-root";
import type { SystemBackupSettings } from "@/lib/shared/contracts/system";

/**
 * "Export settings": one file to keep, or to set up another server the same way.
 * It holds settings and tasks, apps (their rows, compose files and .env, not
 * their data), users (password hashes, two-factor) and, only if asked,
 * integrations with their keys decrypted. The whole file is encrypted with the
 * owner's password, so keys can travel to a server with a different secret key.
 *
 * Import adds what is missing and never overwrites: an existing user, app or
 * task of the same name stays as it is; settings and integrations are replaced.
 * Imported apps are not started: they have no container yet, Start creates it.
 *
 * File: "HOMEIO1" · salt (16) · iv (12) · AES-256-GCM(JSON) · tag (16).
 */

export type ExportPart = "settings" | "apps" | "users" | "integrations";
export const EXPORT_PARTS: ExportPart[] = ["settings", "apps", "users", "integrations"];

export class SettingsExportError extends Error {}

type Row = Record<string, unknown>;
type Payload = { format: "homeio-settings"; version: 1; exportedAt: string; hostname: string; parts: Partial<Record<ExportPart, unknown>> };

const MAGIC = Buffer.from("HOMEIO1");
const INTEGRATION = /^(tailscale|cloudflare|google|push|smtp|webhooks|offsite|vpn)/;
const SECRET_PART = /(Ciphertext|Iv|Tag|Secret)$/;
const SKIP = new Set(["id", "updatedAt", "onboardingState", "onboardingStep", "onboardingCompletedAt", "telemetryInstanceId", "cloudCopyJson", "cloudCopyPasswordSecret"]);

// Keys sealed with this server's secret inside a JSON column or a user's row
// travel in clear inside the encrypted file, marked, and are sealed again by
// the server that reads it.
const CLEAR = "homeio-clear:";

function mapKeys(value: unknown, change: (sealed: string) => string | null): unknown {
  if (Array.isArray(value)) return value.map((v) => mapKeys(v, change));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, k.endsWith("Secret") && typeof v === "string" ? change(v) : mapKeys(v, change)]));
}

export const keysInClear = (json: unknown) =>
  mapKeys(json, (sealed) => {
    const plain = openSecret(sealed);
    return plain ? CLEAR + plain : null;
  });
export const sealKeysAgain = (json: unknown) => mapKeys(json, (v) => (v.startsWith(CLEAR) ? sealSecret(v.slice(CLEAR.length)) : v));

const TWO_FACTOR = ["totpSecret", "totpBackupCodes"] as const;

export function userForExport(user: Row): Row {
  const row = { ...user };
  for (const key of TWO_FACTOR) {
    if (typeof row[key] !== "string") continue;
    try {
      row[key] = CLEAR + totp.decryptSecret(row[key]);
    } catch {
      // Left as it is: only a server with the same secret could read it.
    }
  }
  return row;
}

/** Two-factor that this server cannot read is turned off: kept on, no code would ever open the account. */
export function userFromExport(user: Row): Row {
  const row = { ...user };
  try {
    for (const key of TWO_FACTOR) {
      const value = row[key];
      if (typeof value !== "string") continue;
      if (value.startsWith(CLEAR)) row[key] = totp.encryptSecret(value.slice(CLEAR.length));
      else totp.decryptSecret(value);
    }
    return row;
  } catch {
    return { ...row, totpSecret: null, totpBackupCodes: null, totpEnabled: false, totpEnrolledAt: null };
  }
}

/** An address works only with its token, which is not in the file. Undefined: leave this server's own alone. */
export function remoteAccessAfterImport(here: unknown, imported: unknown) {
  if ((here as { name?: string } | undefined)?.name) return undefined;
  return { apps: (imported as { apps?: string[] } | undefined)?.apps ?? [] };
}

/** Read a single enrolled authenticator from a password-protected settings file.
 * Never returns other account data or resurrects the file's old backup codes. */
export function readAuthenticatorRecovery(file: Buffer, password: string, username: string): string {
  const json = unseal(file, password);
  let payload: Payload;
  try {
    payload = JSON.parse(json) as Payload;
  } catch {
    throw new SettingsExportError("Invalid Homeio settings data.");
  }
  if (payload?.format !== "homeio-settings" || payload.version !== 1 || !Array.isArray(payload.parts?.users)) {
    throw new SettingsExportError("This settings file does not contain accounts.");
  }
  const matches = (payload.parts.users as Row[]).filter(user => user?.username === username);
  if (matches.length !== 1 || matches[0]?.totpEnabled !== true || typeof matches[0]?.totpSecret !== "string") {
    throw new SettingsExportError("No enrolled authenticator for this username in the settings file.");
  }
  const stored = matches[0].totpSecret;
  let secret: string;
  try { secret = stored.startsWith(CLEAR) ? stored.slice(CLEAR.length) : totp.decryptSecret(stored); }
  catch { throw new SettingsExportError("This export cannot recover the authenticator. Create a fresh settings export on the original server."); }
  if (!/^[A-Z2-7]{32}$/.test(secret)) throw new SettingsExportError("Invalid authenticator data in the settings file.");
  return secret;
}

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
      // Not in the database: a file and a systemd timer.
      backup: await (await import("@/lib/server/modules/system/backup-service")).getSystemBackupSettings(),
    };
  }
  if (chosen.includes("integrations")) {
    payload.parts.integrations = {
      plain: Object.fromEntries(Object.entries(row).filter(([k]) => INTEGRATION.test(k) && !SECRET_PART.test(k)).map(([k, v]) => [k, keysInClear(v)])),
      secrets: integrationSecrets(row),
    };
  }
  if (chosen.includes("users")) payload.parts.users = (await db.select().from(users)).map(userForExport);
  if (chosen.includes("apps")) {
    const stacks = await db.select().from(appStacks);
    const custom = new Map((await db.select().from(customStoreApps)).map((app) => [app.appId, app]));
    payload.parts.apps = await Promise.all(
      stacks.map(async (stack) => ({
        row: stack,
        // An app added by hand is in no catalog: without this it could not be started.
        custom: custom.get(stack.appId) ?? null,
        compose: await readFile(stack.composePath, "utf8").catch(() => null),
        env: await readFile(path.join(path.dirname(stack.composePath), ".env"), "utf8").catch(() => null),
      })),
    );
  }

  const day = payload.exportedAt.slice(0, 10);
  return { name: `homeio-settings-${day}.homeio`, file: seal(JSON.stringify(payload), password) };
}

export type ImportSummary = { settings: boolean; integrations: boolean; users: number; apps: number; tasks: number };
export type ImportProgress = { step: "settings" | "users" | "apps"; done: number; total: number };

/** All of it or nothing: a failure half way leaves the server as it was. */
export async function applyImport(file: Buffer, password: string, onProgress: (progress: ImportProgress) => void = () => undefined): Promise<ImportSummary> {
  const payload = JSON.parse(unseal(file, password)) as Payload;
  if (payload.format !== "homeio-settings" || payload.version !== 1) throw new SettingsExportError("This file comes from a newer Homeio");
  const summary = await db.transaction((tx) => importParts(tx, payload, onProgress));
  await startWhatCameIn(payload);
  return summary;
}

/** What runs outside the database, and would otherwise wait for a restart or for somebody to notice. */
async function startWhatCameIn(payload: Payload) {
  const backup = (payload.parts.settings as { backup?: SystemBackupSettings } | undefined)?.backup;
  if (backup?.enabled) {
    const { updateSystemBackupSettings } = await import("@/lib/server/modules/system/backup-service");
    await updateSystemBackupSettings(backup).catch((error) =>
      logServerAction({ level: "warn", layer: "service", action: "settings-import.backup", status: "error", message: "The backup schedule could not be set", error }),
    );
  }
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function importParts(db: Tx, payload: Payload, onProgress: (progress: ImportProgress) => void): Promise<ImportSummary> {
  const summary: ImportSummary = { settings: false, integrations: false, users: 0, apps: 0, tasks: 0 };
  const columns = new Set(Object.keys(settings));
  const update: Row = {};

  const s = payload.parts.settings as { row: Row; tasks: Row[] } | undefined;
  if (s) {
    for (const [k, v] of Object.entries(revive(s.row))) if (columns.has(k) && !SKIP.has(k)) update[k] = v;
    const [here] = await db.select({ remoteAccess: settings.remoteAccessJson }).from(settings).where(eq(settings.id, "singleton")).limit(1);
    update.remoteAccessJson = remoteAccessAfterImport(here?.remoteAccess, update.remoteAccessJson);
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
    for (const [k, v] of Object.entries(i.plain)) if (columns.has(k)) update[k] = sealKeysAgain(v);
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

  const people = (payload.parts.users as Row[] | undefined) ?? [];
  onProgress({ step: "users", done: 0, total: people.length });
  for (const user of people) {
    const taken = await db.select({ id: users.id }).from(users).where(eq(users.username, String(user.username))).limit(1);
    if (taken.length) continue;
    await db.insert(users).values({ ...(revive(userFromExport(user)) as typeof users.$inferInsert), id: randomUUID() });
    summary.users += 1;
  }

  const stacksRoot = resolveStoreStacksRoot();
  const apps = (payload.parts.apps as { row: Row; custom?: Row | null; compose: string | null; env: string | null }[] | undefined) ?? [];
  for (const [index, app] of apps.entries()) {
    onProgress({ step: "apps", done: index, total: apps.length });
    const appId = String(app.row.appId);
    if (!app.compose || !/^[a-z0-9][a-z0-9._-]*$/i.test(appId)) continue;
    if ((await db.select({ id: appStacks.appId }).from(appStacks).where(eq(appStacks.appId, appId)).limit(1)).length) continue;
    const dir = path.join(stacksRoot, path.basename(path.dirname(String(app.row.composePath))) || appId);
    if (!dir.startsWith(stacksRoot + path.sep)) continue;
    await mkdir(dir, { recursive: true });
    const composePath = path.join(dir, path.basename(String(app.row.composePath)) || "docker-compose.yml");
    await writeFile(composePath, app.compose, { mode: 0o600 });
    if (app.env) await writeFile(path.join(dir, ".env"), app.env, { mode: 0o600 });
    await db.insert(appStacks).values({ ...(revive(app.row) as typeof appStacks.$inferInsert), composePath, status: "installed", appDataRoot: null });
    if (app.custom) await db.insert(customStoreApps).values(revive(app.custom) as typeof customStoreApps.$inferInsert).onConflictDoNothing();
    summary.apps += 1;
  }
  onProgress({ step: "apps", done: apps.length, total: apps.length });
  return summary;
}
