import "server-only";

import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { z } from "zod";
import { checkpointScopeSchema, type CheckpointScope } from "./replica-manifest";
import { LocalRecordStore } from "./local-record";
import { openManagedDirectory } from "./storage-measure";
import { assertStagingDatabase, stagingDatabaseName } from "./database-stage-guard";
import { inspectHaDatabase } from "./database-inventory";
import { ClusterStateError } from "./state";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const stageRecord = z.strictObject({
  scope: checkpointScopeSchema, database: z.string().regex(/^homeio_ha_stage_[a-f0-9]{32}$/),
  nonce: digest, catalogDigest: digest, phase: z.enum(["creating", "ready"]),
});
function conflict(reason = "stage-database-conflict"): never {
  throw new ClusterStateError("conflict", reason);
}
type StageRecord = z.infer<typeof stageRecord>;
function parse(value: unknown): StageRecord {
  const item = stageRecord.parse(value);
  if (item.database !== stagingDatabaseName(item.scope.checkpointId)) conflict();
  return item;
}
async function recordStore(root: string, scope: CheckpointScope) {
  const directory = await openManagedDirectory(root);
  try {
    const info = await directory.stat();
    if ((info.mode & 0o077) !== 0 || (process.getuid && info.uid !== process.getuid())) conflict();
  } finally { await directory.close(); }
  return new LocalRecordStore(join(root, scope.checkpointId), "stage.json", parse);
}
function poolFor(localConnectionString: string, database?: string) {
  // This is trusted LOCAL configuration from the service, never a peer DSN.
  const url = new URL(localConnectionString);
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname || !url.pathname || url.hash) conflict();
  if (database) url.pathname = "/" + database;
  const pool = new Pool({ connectionString: url.toString(), max: 1, min: 0, idleTimeoutMillis: 1000, connectionTimeoutMillis: 5000 });
  pool.on("error", () => undefined);
  return pool;
}
const localColumns = [
  "tailscale_tailnet", "tailscale_api_key_ciphertext", "tailscale_api_key_iv", "tailscale_api_key_tag",
  "onboarding_state", "onboarding_step", "onboarding_completed_at", "telemetry_enabled", "telemetry_instance_id",
  "default_storage_root", "terminal_account", "vpn_json", "update_channel",
] as const;
async function seedLocalSettings(local: Pool, stage: Pool) {
  const selected = localColumns.join(", ");
  const rows = await local.query(`SELECT ${selected} FROM public.settings WHERE id='singleton'`);
  if (rows.rowCount !== 1) conflict();
  const values = localColumns.map(column => column === "vpn_json" ? JSON.stringify(rows.rows[0][column]) : rows.rows[0][column]);
  await stage.query(`INSERT INTO public.settings(id,${selected}) VALUES ('singleton',${localColumns.map((_, index) => "$" + (index + 1)).join(",")})
    ON CONFLICT(id) DO UPDATE SET ${localColumns.map(column => column + "=EXCLUDED." + column).join(",")}`, values);
}

/** Create a fresh isolated database using the target's own local PostgreSQL
 * configuration and shipped migrations. No DROP, live replacement, peer SQL,
 * source host settings, or activation. A failed/interrupted creation leaves
 * a durable "creating" record and possibly an isolated DB for explicit
 * recovery; never silently reuses or deletes an existing database.
 */
export async function provisionStageDatabase(options: {
  localConnectionString: string; privateRoot: string; scope: CheckpointScope; catalogDigest: string; signal: AbortSignal;
}) {
  const { localConnectionString, privateRoot, signal } = options;
  const scope = checkpointScopeSchema.parse(options.scope);
  const expected = digest.parse(options.catalogDigest);
  const database = stagingDatabaseName(scope.checkpointId);
  const nonce = randomBytes(32).toString("hex");
  const local = poolFor(localConnectionString);
  let stage: Pool | undefined;
  try {
    signal.throwIfAborted();
    const store = await recordStore(privateRoot, scope);
    const localName = (await local.query("SELECT current_database() AS name")).rows[0]?.name;
    if (typeof localName !== "string" || localName.startsWith("homeio_ha_stage_")) conflict();
    if ((await inspectHaDatabase(local)).digest !== expected) conflict();
    const record = await store.initialize(() => ({ scope, database, nonce, catalogDigest: expected, phase: "creating" }));
    if (record.nonce !== nonce || record.phase !== "creating") conflict();
    signal.throwIfAborted();
    // Name strictly derived from a validated UUID, never a network identifier.
    // No IF NOT EXISTS or takeover of a preexisting database.
    await local.query(`CREATE DATABASE "${database}" TEMPLATE template0`);
    stage = poolFor(localConnectionString, database);
    signal.throwIfAborted();
    if ((await stage.query("SELECT current_database() AS name")).rows[0]?.name !== database) conflict();
    await migrate(drizzle(stage), { migrationsFolder: join(process.cwd(), "drizzle") });
    if ((await inspectHaDatabase(stage)).digest !== expected) conflict();
    await seedLocalSettings(local, stage);
    await stage.query("CREATE SCHEMA homeio_ha_stage");
    await stage.query("CREATE TABLE homeio_ha_stage.marker (checkpoint_id text NOT NULL, nonce text NOT NULL)");
    await stage.query("INSERT INTO homeio_ha_stage.marker VALUES ($1,$2)", [scope.checkpointId, nonce]);
    signal.throwIfAborted();
    await store.update(previous => {
      if (previous.nonce !== nonce || previous.phase !== "creating") conflict();
      return { ...previous, phase: "ready" };
    });
    return { pool: stage, nonce, database };
  } catch (error) {
    await stage?.end().catch(() => undefined);
    console.error("[backup computer] staging database setup failed:",
      error instanceof Error ? error.stack : error);
    return conflict("stage-database-failed");
  } finally { await local.end().catch(() => undefined); }
}

/** Resume only a previously completed stage with the exact local marker,
 * current local record and matching schema. An incomplete stage requires
 * explicit cleanup/reconciliation, never automatic recreation.
 */
export async function reopenStageDatabase(options: {
  localConnectionString: string; privateRoot: string; scope: CheckpointScope; catalogDigest: string;
}) {
  const scope = checkpointScopeSchema.parse(options.scope);
  const record = await (await recordStore(options.privateRoot, scope)).load();
  if (record.phase !== "ready" || record.catalogDigest !== options.catalogDigest ||
      JSON.stringify(record.scope) !== JSON.stringify(scope)) conflict();
  const stage = poolFor(options.localConnectionString, record.database);
  try {
    if ((await inspectHaDatabase(stage)).digest !== record.catalogDigest) conflict();
    const client = await stage.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
      await assertStagingDatabase(client, scope.checkpointId, record.nonce);
      await client.query("ROLLBACK");
    } catch {
      await client.query("ROLLBACK").catch(() => undefined);
      throw new ClusterStateError("conflict");
    } finally { client.release(); }
    return { pool: stage, nonce: record.nonce, database: record.database };
  } catch (error) {
    await stage.end().catch(() => undefined);
    console.error("[backup computer] staging database reopen failed:",
      error instanceof Error ? error.stack : error);
    return conflict("stage-database-failed");
  }
}
