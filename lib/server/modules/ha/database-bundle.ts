import "server-only";

import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, readdir, type FileHandle } from "node:fs/promises";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { openManagedDirectory } from "./storage-measure";
import { checkpointScopeSchema, type CheckpointScope } from "./replica-manifest";
import { assertPortableAdapterCoverage } from "./data-policy";
import { readHaDatabaseCatalog } from "./database-inventory";
import { assertStagingDatabase } from "./database-stage-guard";
import { exportPortableUsers, restorePortableUsers, type PortableUser } from "./user-data-adapter";
import { exportPortableTable, restorePortableTable, type PortableTable, type PortableTableRow,
  type PhotoCompatibilityCheck, type StackCompatibilityCheck } from "./portable-table-adapter";
import { exportIngressSettings, restoreIngressSettings } from "./ingress-settings-adapter";
import { exportIntegrationSettings, restoreIntegrationSettings } from "./integration-settings-adapter";
import { secretTransferHeaderSchema, secretEnvelopeSchema, type createSecretSealer, type createSecretOpener } from "./secret-envelope";
import { ClusterStateError } from "./state";

// Fixed dependency order, including photos before album membership/ML results
// and users before all personal data. Data-policy coverage rejects omissions.
const tables = ["desktop_links", "file_history_preferences", "photos", "photo_albums", "photo_people", "photo_album_items",
  "photo_embeddings", "photo_faces", "custom_store_apps", "container_customizations", "app_stacks", "notifications", "mcp_keys",
  "scheduled_tasks", "app_health", "files_google_drive_tokens", "file_share_links", "files_favorites", "files_trash_entries",
  "files_local_shares", "files_network_shares", "file_versions"] as const satisfies readonly PortableTable[];
const files = ["users.ndjson", ...tables.map(table => table + ".ndjson"), "bundle.json"].sort();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const snapshot = z.strictObject({ rows: z.number().int().min(0).max(10_000_000), digest });
const manifestSchema = z.strictObject({
  version: z.literal(1), scope: checkpointScopeSchema, catalogDigest: digest, header: secretTransferHeaderSchema,
  users: snapshot, tables: z.array(snapshot.extend({ table: z.enum(tables) })).length(tables.length),
  ingress: secretEnvelopeSchema, integrations: z.record(z.string().max(100), secretEnvelopeSchema),
});
const userRecord = z.strictObject({ id: z.string().min(1).max(256), envelope: secretEnvelopeSchema });
const tableRecord = z.strictObject({ keyDigest: digest, envelopes: z.array(secretEnvelopeSchema).min(1).max(128) });
type Sealer = Awaited<ReturnType<typeof createSecretSealer>>;
type Opener = Awaited<ReturnType<typeof createSecretOpener>>;
type DatabaseBundleManifest = z.infer<typeof manifestSchema>;
const MAX_LINE = 8 * 1024 * 1024;
const MAX_MANIFEST = 1024 * 1024;
function conflict(reason = "database-bundle-conflict"): never {
  throw new ClusterStateError("conflict", reason);
}
/** Safe exact stage/sub-reason for the toast and log: stage names and
 * reason/PG/errno codes only — never row data, paths or secrets. The old
 * catch-all hid which table/settings stage failed in the DinD lab. */
function bundleDetail(stage: string, error: unknown): string {
  const reason = error instanceof ClusterStateError ? error.reason : undefined;
  const code = (error as { code?: unknown } | null)?.code;
  const safeCode = typeof code === "string" && /^[A-Z0-9_-]{1,40}$/.test(code) ? code : undefined;
  return `stage=${stage}` + (reason ? `; reason=${reason}` : safeCode ? `; code=${safeCode}` : "");
}
function withinBudget(value: number) {
  if (!Number.isSafeInteger(value) || value < 1) conflict();
}
async function privateDirectory(directory: string) {
  const handle = await openManagedDirectory(directory);
  try {
    const stat = await handle.stat();
    if ((stat.mode & 0o077) !== 0 || (process.getuid && stat.uid !== process.getuid())) conflict();
    return handle;
  } catch (error) { await handle.close(); throw error; }
}
function filePath(directory: FileHandle, name: string) {
  if (!files.includes(name)) conflict();
  return "/proc/self/fd/" + directory.fd + "/" + name;
}
function hash(data: Buffer) { return createHash("sha256").update(data).digest("hex"); }
function checkBudget(maxBytes: number) {
  withinBudget(maxBytes);
  let total = 0;
  return (n: number) => { total += n; if (!Number.isSafeInteger(total) || total > maxBytes) conflict(); };
}
async function writeAll(file: FileHandle, data: Buffer) {
  for (let offset = 0; offset < data.length;) {
    const { bytesWritten } = await file.write(data, offset, data.length - offset);
    if (!bytesWritten) conflict();
    offset += bytesWritten;
  }
}
async function writeRecords<T, R>(directory: FileHandle, name: string, budget: (n: number) => void,
  produce: (emit: (row: T) => Promise<void>) => Promise<R>) {
  const file = await open(filePath(directory, name), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    const result = await produce(async row => {
      const data = Buffer.from(JSON.stringify(row) + "\n");
      if (data.length > MAX_LINE) conflict();
      budget(data.length);
      await writeAll(file, data);
    });
    await file.sync();
    return result;
  } finally { await file.close(); }
}
async function openRecordFile(directory: FileHandle, name: string, budget: (n: number) => void) {
  const file = await open(filePath(directory, name), constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.nlink !== 1 || (info.mode & 0o777) !== 0o600 || (process.getuid && info.uid !== process.getuid())) conflict();
    budget(info.size);
    return { file, info };
  } catch (error) { await file.close(); throw error; }
}
async function unchanged(file: FileHandle, before: Awaited<ReturnType<FileHandle["stat"]>>) {
  const after = await file.stat();
  if (after.dev !== before.dev || after.ino !== before.ino || after.size !== before.size ||
      after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs || after.nlink !== 1) conflict();
}
async function* readRecords<T>(directory: FileHandle, name: string, budget: (n: number) => void,
  schema: z.ZodType<T>, signal: AbortSignal): AsyncGenerator<T> {
  const { file, info } = await openRecordFile(directory, name, budget);
  try {
    const buffer = Buffer.alloc(64 * 1024);
    let tail = Buffer.alloc(0), total = 0;
    while (total < info.size) {
      signal.throwIfAborted();
      const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, info.size - total), total);
      if (!bytesRead) conflict();
      total += bytesRead;
      const chunk = Buffer.concat([tail, buffer.subarray(0, bytesRead)]);
      let offset = 0;
      for (let end = chunk.indexOf(10, offset); end !== -1; end = chunk.indexOf(10, offset)) {
        if (end === offset || end - offset >= MAX_LINE) conflict();
        yield schema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(chunk.subarray(offset, end))));
        offset = end + 1;
      }
      tail = Buffer.from(chunk.subarray(offset));
      if (tail.length >= MAX_LINE) conflict();
    }
    if (tail.length) conflict();
    await unchanged(file, info);
  } finally { await file.close(); }
}
async function readManifest(directory: FileHandle, expected: string, budget: (n: number) => void) {
  const { file, info } = await openRecordFile(directory, "bundle.json", budget);
  try {
    if (!info.size || info.size > MAX_MANIFEST) conflict();
    const buffer = Buffer.alloc(info.size);
    for (let offset = 0; offset < buffer.length;) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) conflict();
      offset += bytesRead;
    }
    await unchanged(file, info);
    if (hash(buffer) !== expected) conflict();
    const manifest = manifestSchema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer)));
    if (!manifest.tables.every((table, index) => table.table === tables[index])) conflict();
    return manifest;
  } finally { await file.close(); }
}

/** Capture a consistent DB-only bundle into an empty, locally approved
 * private spool. Caller must quiesce workload writes across all datasets,
 * provision storage budget and bind this directory's verified file manifest
 * to the authenticated checkpoint. A failure leaves an incomplete, unusable
 * spool for coordinator cleanup; bundle.json is published only at the end.
 * No plaintext application secrets ever enter the spool.
 */
export async function captureDatabaseBundle(options: {
  pool: Pick<Pool, "connect">; directory: string; scope: CheckpointScope;
  sealer: Sealer; maxBytes: number; signal: AbortSignal;
}) {
  const { pool, directory, scope, sealer, maxBytes, signal } = options;
  assertPortableAdapterCoverage(["users", "settings", ...tables]);
  if (JSON.stringify(checkpointScopeSchema.parse(scope)) !== JSON.stringify(sealer.scope)) conflict();
  const budget = checkBudget(maxBytes);
  const root = await privateDirectory(directory);
  try {
    if ((await readdir("/proc/self/fd/" + root.fd)).length) conflict();
    const client = await pool.connect();
    let failed = true;
    let stage = "catalog";
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      await client.query("SET LOCAL lock_timeout = '2s'");
      await client.query("SET LOCAL statement_timeout = '60s'");
      await client.query("SET LOCAL search_path = pg_catalog");
      const catalog = await readHaDatabaseCatalog(client);
      stage = "users";
      const users = await writeRecords<PortableUser, DatabaseBundleManifest["users"]>(root, "users.ndjson", budget,
        emit => exportPortableUsers(client, sealer, signal, emit));
      if (!users.rows) conflict();
      stage = "settings";
      const ingress = await exportIngressSettings(client, sealer, signal);
      const integrations = await exportIntegrationSettings(client, sealer, signal);
      const results: DatabaseBundleManifest["tables"] = [];
      for (const table of tables) {
        stage = "table:" + table;
        results.push(await writeRecords<PortableTableRow, DatabaseBundleManifest["tables"][number]>(root, table + ".ndjson", budget,
          emit => exportPortableTable({ client, table, signal, sealer, emit })));
      }
      stage = "manifest";
      const manifest = manifestSchema.parse({ version: 1, scope, catalogDigest: catalog.digest,
        header: sealer.header, users, tables: results, ingress, integrations });
      const data = Buffer.from(JSON.stringify(manifest));
      if (data.length > MAX_MANIFEST) conflict();
      budget(data.length);
      signal.throwIfAborted();
      await client.query("COMMIT");
      const file = await open(filePath(root, "bundle.json"), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      try { await writeAll(file, data); await file.sync(); } finally { await file.close(); }
      await root.sync();
      signal.throwIfAborted();
      failed = false;
      return { manifestDigest: hash(data), catalogDigest: catalog.digest, header: manifest.header };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw new ClusterStateError("conflict", "database-bundle-conflict", bundleDetail(stage, error));
    } finally { client.release(failed); }
  } finally { await root.close(); }
}

async function assertExcludedEmpty(client: Pick<PoolClient, "query">) {
  const result = await client.query(`SELECT 1 FROM (
    SELECT 1 FROM public.sessions UNION ALL SELECT 1 FROM public.sign_in_events UNION ALL SELECT 1 FROM public.app_operations
    UNION ALL SELECT 1 FROM public.scheduled_task_executions UNION ALL SELECT 1 FROM public.pairing_codes
    UNION ALL SELECT 1 FROM public.mcp_activity UNION ALL SELECT 1 FROM public.apps
  ) excluded LIMIT 1`);
  if (result.rows.length) conflict();
}

/** Restore from fully authenticated dataset bytes, not an untrusted path,
 * into a fresh marked isolated target DB. Caller supplies validated recipient
 * opener, trusted scope/digest, and real compatibility verifiers. Never
 * opens a live app DB, enables ingress, or grants ownership.
 */
export async function restoreDatabaseBundle(options: {
  pool: Pick<Pool, "connect">; directory: string; scope: CheckpointScope; localNonce: string;
  expectedManifestDigest: string; opener: Opener; maxBytes: number; signal: AbortSignal;
  verifyPhotoCompatibility: PhotoCompatibilityCheck; verifyStackCompatibility: StackCompatibilityCheck;
}) {
  const { pool, directory, scope, localNonce, expectedManifestDigest, opener, maxBytes, signal } = options;
  assertPortableAdapterCoverage(["users", "settings", ...tables]);
  const budget = checkBudget(maxBytes);
  const root = await privateDirectory(directory);
  try {
    if (JSON.stringify((await readdir("/proc/self/fd/" + root.fd)).sort()) !== JSON.stringify(files)) conflict();
    const manifest = await readManifest(root, expectedManifestDigest, budget);
    if (JSON.stringify(manifest.scope) !== JSON.stringify(checkpointScopeSchema.parse(scope)) ||
        JSON.stringify(manifest.scope) !== JSON.stringify(opener.scope) ||
        JSON.stringify(manifest.header) !== JSON.stringify(opener.header) || !manifest.users.rows) conflict();
    const client = await pool.connect();
    let failed = true;
    let stage = "staging";
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
      await client.query("SET LOCAL lock_timeout = '2s'");
      await client.query("SET LOCAL statement_timeout = '60s'");
      await client.query("SET LOCAL search_path = pg_catalog");
      await assertStagingDatabase(client, scope.checkpointId, localNonce);
      if ((await readHaDatabaseCatalog(client)).digest !== manifest.catalogDigest) conflict();
      await assertExcludedEmpty(client);
      const common = { client, checkpointId: scope.checkpointId, localNonce, opener, signal };
      stage = "users";
      await restorePortableUsers({ ...common, records: readRecords(root, "users.ndjson", budget, userRecord, signal), expected: manifest.users });
      stage = "settings";
      const ingress = await restoreIngressSettings({ ...common, envelope: manifest.ingress });
      const integrations = await restoreIntegrationSettings({ ...common, envelopes: manifest.integrations });
      for (const expected of manifest.tables) {
        stage = "table:" + expected.table;
        await restorePortableTable({ ...common, table: expected.table, expected,
          records: readRecords(root, expected.table + ".ndjson", budget, tableRecord, signal),
          verifyPhotoCompatibility: options.verifyPhotoCompatibility, verifyStackCompatibility: options.verifyStackCompatibility });
      }
      signal.throwIfAborted();
      await assertExcludedEmpty(client);
      await client.query("COMMIT");
      failed = false;
      return { manifestDigest: expectedManifestDigest, catalogDigest: manifest.catalogDigest, ingress, integrations };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw new ClusterStateError("conflict", "database-restore-conflict", bundleDetail(stage, error));
    } finally { client.release(failed); }
  } finally { await root.close(); }
}

/** Read bundle metadata from a verified materialized DB dataset. The caller
 * must have verified every file (including bundle.json) against the signed
 * checkpoint manifest first; restore re-checks manifestDigest in-transaction. */
export async function readDatabaseBundleManifest(directory: string): Promise<{
  manifestDigest: string;
  catalogDigest: string;
  header: DatabaseBundleManifest["header"];
  scope: CheckpointScope;
}> {
  const root = await privateDirectory(directory);
  try {
    const { file, info } = await openRecordFile(root, "bundle.json", checkBudget(MAX_MANIFEST));
    try {
      if (!info.size || info.size > MAX_MANIFEST) conflict();
      const buffer = Buffer.alloc(info.size);
      for (let offset = 0; offset < buffer.length;) {
        const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset);
        if (!bytesRead) conflict();
        offset += bytesRead;
      }
      await unchanged(file, info);
      const manifest = manifestSchema.parse(
        JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer)),
      );
      if (!manifest.tables.every((table, index) => table.table === tables[index])) conflict();
      return {
        manifestDigest: hash(buffer), catalogDigest: manifest.catalogDigest,
        header: manifest.header, scope: manifest.scope,
      };
    } finally { await file.close(); }
  } finally { await root.close(); }
}
