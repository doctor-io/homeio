import "server-only";

import { createHash } from "node:crypto";
import type { PoolClient, QueryResult } from "pg";
import { z } from "zod";
import { decryptSecret, encryptSecret } from "@/lib/server/modules/auth/totp-crypto";
import type { createSecretSealer, createSecretOpener, SecretEnvelope } from "./secret-envelope";
import { ClusterStateError } from "./state";
import { assertStagingDatabase, transactionMode } from "./database-stage-guard";
export { stagingDatabaseName } from "./database-stage-guard";

const MAX_USERS = 100_000;
const PAGE = 64;
const date = z.string().max(64).refine(value => Number.isFinite(Date.parse(value)));
const nullableSecret = z.string().min(1).max(32 * 1024).nullable();
const userSchema = z.strictObject({
  id: z.string().min(1).max(256), username: z.string().min(1).max(1024),
  password_hash: z.string().min(1).max(4096), created_at: date,
  totp_secret: nullableSecret, totp_enabled: z.boolean(), totp_backup_codes: nullableSecret,
  totp_enrolled_at: date.nullable(), tour_seen_at: date.nullable(), password_changed_at: date.nullable(),
});
const idSchema = z.string().min(1).max(256);
type User = z.infer<typeof userSchema>;
type Sealer = Pick<Awaited<ReturnType<typeof createSecretSealer>>, "seal">;
type Opener = Pick<Awaited<ReturnType<typeof createSecretOpener>>, "open">;
export type PortableUser = { id: string; envelope: SecretEnvelope };
export type UserSnapshot = { rows: number; digest: string };
type Client = Pick<PoolClient, "query">;

function conflict(reason = "user-data-restore-conflict"): never {
  throw new ClusterStateError("conflict", reason);
}
function label(id: string) { return "users:" + createHash("sha256").update(id).digest("hex"); }
function ordered(previous: string | null, next: string) {
  if (previous !== null && Buffer.compare(Buffer.from(previous), Buffer.from(next)) >= 0) conflict();
}
function shape(row: User) {
  // A partially completed TOTP enrollment needs explicit completion or
  // cancellation before taking a consistent account snapshot.
  if (row.totp_enabled ? !row.totp_secret : Boolean(row.totp_secret || row.totp_backup_codes || row.totp_enrolled_at)) conflict();
}
function validatePlain(row: User) {
  shape(row);
  if (row.totp_secret && !/^[A-Z2-7]{16,128}$/.test(row.totp_secret)) conflict();
  if (row.totp_backup_codes) {
    const parsed: unknown = JSON.parse(row.totp_backup_codes);
    if (!Array.isArray(parsed) || parsed.length > 100 ||
        parsed.some(value => typeof value !== "string" || !value.length || value.length > 512)) conflict();
  }
}

/** Rewrap the entire account row; source TOTP/session encryption keys never
 * leave the source. Password hashes and user IDs survive, sessions do not
 * participate. No plaintext account/secret record is written to a spool.
 */
export function sealPortableUser(input: unknown, sealer: Sealer): PortableUser {
  try {
    const row = userSchema.parse(input);
    if (row.totp_enabled) shape(row);
    // A pending (not yet enabled) TOTP enrollment is local transient
    // state: strip it instead of blocking the whole copy. Enabled TOTP
    // still rewraps exactly; nothing enabled is ever dropped.
    const source = row.totp_enabled ? row : {
      ...row, totp_secret: null, totp_backup_codes: null, totp_enrolled_at: null,
    };
    const plain = {
      ...source,
      totp_secret: source.totp_secret ? decryptSecret(source.totp_secret) : null,
      totp_backup_codes: source.totp_backup_codes ? decryptSecret(source.totp_backup_codes) : null,
    };
    validatePlain(plain);
    return { id: row.id, envelope: sealer.seal(label(row.id), JSON.stringify(plain)) };
  } catch { return conflict(); }
}

export function openPortableUser(record: PortableUser, opener: Opener): User {
  try {
    const id = idSchema.parse(record.id);
    const row = userSchema.parse(JSON.parse(opener.open(label(id), record.envelope)));
    if (row.id !== id) conflict();
    validatePlain(row);
    return { ...row, totp_secret: row.totp_secret ? encryptSecret(row.totp_secret) : null,
      totp_backup_codes: row.totp_backup_codes ? encryptSecret(row.totp_backup_codes) : null };
  } catch { return conflict(); }
}

function digestStart() { return createHash("sha256").update("homeio-ha-users-v1\n"); }
function recordBytes(record: PortableUser) { return JSON.stringify([record.id, record.envelope]) + "\n"; }

/** Export bounded batches under the caller's already-open consistent DB
 * snapshot. All future database table adapters must use this SAME transaction.
 * The caller owns source quiescence, capture key/header persistence and spool.
 */
export async function exportPortableUsers(client: Client, sealer: Sealer, signal: AbortSignal,
  emit: (record: PortableUser) => Promise<void>): Promise<UserSnapshot> {
  try {
    await transactionMode(client, true);
    const hash = digestStart();
    let rows = 0, previous: string | null = null;
    for (;;) {
      signal.throwIfAborted();
      const page: QueryResult<{ id: string; row: unknown }> = await client.query<{ id: string; row: unknown }>(`
        SELECT id, CASE WHEN octet_length(to_jsonb(u)::text) <= 65536 THEN to_jsonb(u) END AS row
        FROM public.users u WHERE ($1::text IS NULL OR id COLLATE "C" > $1 COLLATE "C")
        ORDER BY id COLLATE "C" LIMIT ${PAGE}`, [previous]);
      if (!page.rows.length) break;
      for (const item of page.rows) {
        signal.throwIfAborted();
        const row = sealPortableUser(item.row, sealer);
        if (row.id !== item.id || ++rows > MAX_USERS) conflict();
        ordered(previous, row.id);
        hash.update(recordBytes(row));
        await emit(row);
        previous = row.id;
      }
      if (page.rows.length < PAGE) break;
    }
    return { rows, digest: hash.digest("hex") };
  } catch { return conflict(); }
}

/** Insert only into an independently provisioned EMPTY staging database,
 * with checkpoint-specific name and locally persisted marker. No production
 * truncate/update/delete, no commits or activation. On failure roll back the
 * entire staging transaction; caller must discard the connection if rollback
 * itself fails. All fields are fixed SQL parameters.
 */
export async function restorePortableUsers(options: {
  client: Client; checkpointId: string; localNonce: string; opener: Opener;
  records: AsyncIterable<PortableUser>; expected: UserSnapshot; signal: AbortSignal;
}) {
  const { client, checkpointId, localNonce, opener, records, expected, signal } = options;
  try {
    if (!Number.isSafeInteger(expected.rows) || expected.rows < 0 || expected.rows > MAX_USERS ||
        !/^[a-f0-9]{64}$/.test(expected.digest)) conflict();
    await assertStagingDatabase(client, checkpointId, localNonce);
    if ((await client.query("SELECT 1 FROM public.users LIMIT 1")).rows.length) conflict();
    const hash = digestStart();
    let rows = 0, previous: string | null = null;
    for await (const record of records) {
      signal.throwIfAborted();
      const user = openPortableUser(record, opener);
      ordered(previous, user.id);
      if (++rows > expected.rows) conflict();
      hash.update(recordBytes(record));
      await client.query(`
        INSERT INTO public.users (id, username, password_hash, created_at, totp_secret, totp_enabled,
          totp_backup_codes, totp_enrolled_at, tour_seen_at, password_changed_at)
        SELECT id, username, password_hash, created_at, totp_secret, totp_enabled,
          totp_backup_codes, totp_enrolled_at, tour_seen_at, password_changed_at
        FROM jsonb_populate_record(NULL::public.users, $1::jsonb)`, [JSON.stringify(user)]);
      previous = user.id;
    }
    signal.throwIfAborted();
    if (rows !== expected.rows || hash.digest("hex") !== expected.digest) conflict();
    return { rows, digest: expected.digest };
  } catch {
    await client.query("ROLLBACK").catch(() => undefined);
    return conflict();
  }
}
