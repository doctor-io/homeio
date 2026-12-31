import "server-only";

import { createHash } from "node:crypto";
import path from "node:path";
import type { PoolClient } from "pg";
import { tableDisposition } from "./data-policy";
import { assertStagingDatabase, transactionMode } from "./database-stage-guard";
import type { createSecretSealer, createSecretOpener, SecretEnvelope } from "./secret-envelope";
import { ClusterStateError } from "./state";
import { decryptSecret, encryptSecret } from "@/lib/server/modules/files/secrets";
import { manifestPathSegments } from "./replica-manifest";
import { decodeVersion } from "@/lib/server/modules/files/file-history-policy";
import { historyFolder } from "@/lib/shared/contracts/file-history";

const specs = {
  // Session continuity across a switch: id/user/expiry/lock only. The
  // device columns (user_agent, ip, last_seen_at) stay on the computer
  // that saw them, and expired sessions are not copied at all.
  sessions: { policy: "adapter", keys: ["id"],
    columns: ["id", "user_id", "expires_at", "created_at", "locked_at"],
    filter: "expires_at > now()", maxRows: 100_000 },
  desktop_links: { policy: "shared", keys: ["id"], columns: ["id", "name", "url", "icon_url", "created_at"] },
  file_history_preferences: { policy: "shared", keys: ["user_id"], columns: ["user_id", "settings"] },
  photo_albums: { policy: "shared", keys: ["id"], columns: ["id", "name", "cover_photo_id", "created_at"] },
  photo_people: { policy: "shared", keys: ["id"], columns: ["id", "name", "hidden", "cover_face_id", "created_at"] },
  photo_album_items: { policy: "shared", keys: ["album_id", "photo_id"], columns: ["album_id", "photo_id", "added_at"] },
  // These are independently reviewed adapters, not a generic dynamic copy.
  custom_store_apps: { policy: "adapter", keys: ["app_id"], columns: ["app_id", "name", "icon_url", "web_ui_url", "source_type",
    "source_text", "compose_content", "repository_url", "source_url", "source_ref", "source_checksum", "last_imported_at", "created_at", "updated_at"] },
  container_customizations: { policy: "adapter", keys: ["container_name"], columns: ["container_name", "display_name", "icon_url", "dashboard_url", "updated_at"] },
  notifications: { policy: "adapter", keys: ["id"], columns: ["id", "title", "body", "kind", "category", "read", "created_at"] },
  mcp_keys: { policy: "adapter", keys: ["id"], columns: ["id", "name", "key_hash", "key_hint", "scope", "created_at", "last_used_at"],
    reset: { last_used_at: "NULL" } },
  scheduled_tasks: { policy: "adapter", keys: ["id"], columns: ["id", "label", "task_type", "task_config", "cron_expression", "enabled", "last_run_at",
    "last_run_status", "last_run_output", "next_run_at", "created_at", "updated_at"],
    // Staging is isolated and becomes live only on a fenced switch, so
    // enabled tasks and their schedule replicate as-is.
    reset: { last_run_output: "NULL" } },
  files_google_drive_tokens: { policy: "adapter", keys: ["id"], columns: ["id", "email", "display_name", "access_token_ciphertext",
    "access_token_iv", "access_token_tag", "refresh_token_ciphertext", "refresh_token_iv", "refresh_token_tag", "expires_at", "created_at", "updated_at"],
    secretGroups: [{ prefix: "access_token", required: true }, { prefix: "refresh_token", required: false }] },
  files_favorites: { policy: "adapter", keys: ["user_id"], columns: ["user_id", "paths", "updated_at"] },
  file_share_links: { policy: "adapter", keys: ["token"], columns: ["token", "path", "expires_at", "password_hash", "allow_download", "created_at"] },
  files_trash_entries: { policy: "adapter", keys: ["id"], columns: ["id", "trash_path", "original_path", "deleted_at"] },
  files_local_shares: { policy: "adapter", keys: ["id"], columns: ["id", "share_name", "source_path", "shared_path", "created_at", "updated_at"] },
  files_network_shares: { policy: "adapter", keys: ["id"], columns: ["id", "host", "share", "username", "password_ciphertext", "password_iv", "password_tag", "mount_path", "created_at", "updated_at"],
    secretGroups: [{ prefix: "password", required: true }] },
  file_versions: { policy: "adapter", keys: ["id"], columns: ["id", "user_id", "path", "captured_at", "size_bytes", "stored_bytes", "digest", "payload"], maxBytes: 256 * 1024 },
  photos: { policy: "adapter", keys: ["id"], columns: ["id", "path", "size_bytes", "mtime", "taken_at", "width", "height", "is_video", "lat", "lon", "place", "camera", "exposure",
    "favorite", "has_thumb", "ml_done", "indexed_at", "missing_since"] },
  photo_embeddings: { policy: "adapter", keys: ["photo_id"], columns: ["photo_id", "clip"] },
  photo_faces: { policy: "adapter", keys: ["id"], columns: ["id", "photo_id", "person_id", "x1", "y1", "x2", "y2", "score", "embedding"] },
  app_stacks: { policy: "adapter", keys: ["app_id"], columns: ["app_id", "template_name", "stack_name", "compose_path", "status", "web_ui_port", "web_ui_url",
    "tunnel_subdomain", "public_access", "public_rate_limit", "app_data_root", "env_json", "display_name", "icon_url", "installed_at", "updated_at", "is_up_to_date",
    "last_update_check", "local_digest", "remote_digest"], reset: { last_update_check: "NULL" }, maxBytes: 256 * 1024 },
  app_health: { policy: "adapter", keys: ["app_id"], columns: ["app_id", "restart_policy", "max_restarts", "window_minutes", "state", "restart_count",
    "window_started_at", "last_transition_at", "muted_until", "created_at", "updated_at"],
    // Restart policy is an app setting and replicates; only the
    // observed health counters start fresh on the new main computer.
    reset: { state: "'unknown'", restart_count: "0", window_started_at: "NULL", last_transition_at: "NULL", muted_until: "NULL" } },
} as const;
export type PortableTable = keyof typeof specs;
type Spec = { policy: "shared" | "adapter"; keys: readonly string[]; columns: readonly string[]; reset?: Readonly<Record<string, string>>; maxBytes?: number; maxRows?: number; filter?: string; secretGroups?: readonly { prefix: string; required: boolean }[] };
type Client = Pick<PoolClient, "query">;
type Sealer = Pick<Awaited<ReturnType<typeof createSecretSealer>>, "seal">;
type Opener = Pick<Awaited<ReturnType<typeof createSecretOpener>>, "open">;
export type PortableTableRow = { keyDigest: string; envelopes: SecretEnvelope[] };
export type TableSnapshot = { table: PortableTable; rows: number; digest: string };
const MAX_ROWS = 10_000_000;
const MAX_ROW_BYTES = 64 * 1024;
// Legitimate rows can be large (task output, notification body, desktop
// icon data URL, compose/env). Chunk-seal up to 4 MiB instead of blocking
// the whole copy at 64 KiB; bundle line/envelope caps match this bound.
const MAX_PORTABLE_ROW_BYTES = 4 * 1024 * 1024;
function conflict(reason = "database-restore-conflict"): never {
  throw new ClusterStateError("conflict", reason);
}
function approved(table: PortableTable): Spec {
  if (!Object.hasOwn(specs, table)) conflict();
  const spec = specs[table];
  if (tableDisposition(table) !== spec.policy) conflict();
  return spec;
}
function rowKeys(raw: unknown, spec: Spec): string[] {
  if (typeof raw !== "string" || Buffer.byteLength(raw) > (spec.maxBytes ?? MAX_PORTABLE_ROW_BYTES)) conflict();
  const row: unknown = JSON.parse(raw);
  if (!row || typeof row !== "object" || Array.isArray(row)) conflict();
  const data = row as Record<string, unknown>;
  if (Object.keys(data).length !== spec.columns.length || !spec.columns.every(column => Object.hasOwn(data, column))) conflict();
  return spec.keys.map(key => {
    const value = data[key];
    if (typeof value !== "string" || !value.length || Buffer.byteLength(value) > 1024 || value.includes("\0")) conflict();
    return value;
  });
}
function digestKeys(keys: readonly string[]) {
  return createHash("sha256").update(JSON.stringify(keys)).digest("hex");
}
function label(table: PortableTable, keyDigest: string) { return "portable:" + table + ":" + keyDigest; }

function relative(value: unknown, allowHidden = true) {
  if (typeof value !== "string" || !value) conflict();
  const segments = manifestPathSegments(value);
  if (!allowHidden && segments.some(segment => segment.startsWith("."))) conflict();
  return segments;
}
function checkFilePaths(table: PortableTable, raw: string) {
  const row = JSON.parse(raw);
  if (table === "files_favorites") {
    if (!Array.isArray(row.paths) || row.paths.length > 100 || new Set(row.paths).size !== row.paths.length) conflict();
    for (const path of row.paths) relative(path);
  } else if (table === "file_share_links") {
    if (typeof row.token !== "string" || !/^[A-Za-z0-9_-]{16,64}$/.test(row.token)) conflict();
    relative(row.path, false);
  } else if (table === "files_trash_entries") {
    const parts = relative(row.trash_path);
    if (parts[0] !== "Trash" || parts.length < 2) conflict();
    relative(row.original_path);
  }
}
function checkShares(table: PortableTable, raw: string) {
  const row = JSON.parse(raw);
  if (table === "files_local_shares") {
    if (typeof row.share_name !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(row.share_name) ||
        row.shared_path !== "Shared/" + row.share_name) conflict();
    const source = relative(row.source_path);
    if (["Trash", "Network", "Shared", "Removable"].includes(source[0])) conflict();
  } else if (table === "files_network_shares") {
    const sanitize = (value: unknown, fallback: string) => {
      if (typeof value !== "string" || !value.trim() || value.length > 255) conflict();
      return value.trim().replace(/[^a-zA-Z0-9\-\.\' \(\)_]/g, "").replace(/\s+/g, " ").trim() || fallback;
    };
    const parts = relative(row.mount_path);
    if (parts.length !== 3 || row.mount_path !== "Network/" + sanitize(row.host, "host") + "/" + sanitize(row.share, "share")) conflict();
  }
}
function checkHistory(raw: string) {
    const row = JSON.parse(raw);
    relative(row.path, false);
    if (!historyFolder(row.path) || row.path.length > 1024 || typeof row.payload !== "string" ||
        !Number.isSafeInteger(row.size_bytes) || !Number.isSafeInteger(row.stored_bytes) ||
        row.stored_bytes !== Buffer.byteLength(row.payload) + Buffer.byteLength(row.path) + 512) conflict();
    decodeVersion({ payload: row.payload, sizeBytes: row.size_bytes, digest: row.digest });
}
function checkPhotos(table: PortableTable, raw: string) {
  const row = JSON.parse(raw);
  if (table === "photos") {
    const parts = relative(row.path, false);
    if (parts.length < 2 || parts[0] !== "Pictures") conflict();
  } else {
    const vector = table === "photo_faces" ? row.embedding : row.clip;
    if (!Array.isArray(vector) || !vector.length || vector.length > 8192 || vector.some(value => typeof value !== "number" || !Number.isFinite(value))) conflict();
    if (table === "photo_faces" && (![row.x1, row.x2, row.y1, row.y2, row.score].every(value => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1) ||
        row.x1 > row.x2 || row.y1 > row.y2)) conflict();
  }
}

function canonicalAbsolute(value: unknown) {
  if (typeof value !== "string" || !value.startsWith("/") || value === "/" || path.posix.resolve(value) !== value) conflict();
  manifestPathSegments(value.slice(1));
}
function checkStack(raw: string) {
  const row = JSON.parse(raw);
  if (!["installed", "not_installed", "error", "installing", "updating", "uninstalling"].includes(row.status)) conflict();
  if (row.status !== "not_installed" || row.compose_path !== "") canonicalAbsolute(row.compose_path);
  if (row.app_data_root !== null) canonicalAbsolute(row.app_data_root);
  if (!row.env_json || typeof row.env_json !== "object" || Array.isArray(row.env_json) ||
      (row.web_ui_port !== null && (!Number.isSafeInteger(row.web_ui_port) || row.web_ui_port < 1 || row.web_ui_port > 65535))) conflict();
}
export type StackCompatibilityCheck = (stack: {
  appId: string; stackName: string; composePath: string; appDataRoot: string | null;
  webUiPort: number | null; webUiUrl: string | null; status: string;
}) => Promise<{ composePath: string; appDataRoot: string | null } | void>;
async function checkStackCompatibility(table: PortableTable, raw: string, verify?: StackCompatibilityCheck): Promise<string> {
  if (table !== "app_stacks") return raw;
  if (!verify) conflict();
  const row = JSON.parse(raw);
  // The destination maps the app's folders onto its own stacks/app-data
  // roots (paths differ between computers; the copied folders arrive in
  // staging and publish on switch). No compose/env bind-mount rewriting.
  const mapped = await verify({ appId: row.app_id, stackName: row.stack_name, composePath: row.compose_path,
    appDataRoot: row.app_data_root, webUiPort: row.web_ui_port, webUiUrl: row.web_ui_url, status: row.status });
  if (!mapped) return raw;
  row.compose_path = mapped.composePath;
  row.app_data_root = mapped.appDataRoot;
  return JSON.stringify(row);
}

function checkSessions(raw: string) {
  const row = JSON.parse(raw);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const date = (value: unknown) =>
    typeof value === "string" && value.length <= 64 && Number.isFinite(Date.parse(value));
  if (!uuid.test(row.id) || typeof row.user_id !== "string" || !row.user_id.length ||
      row.user_id.length > 256 || !date(row.expires_at) || !date(row.created_at) ||
      (row.locked_at !== null && !date(row.locked_at)) ||
      Date.parse(row.expires_at) <= Date.parse(row.created_at)) conflict();
}

function checkContent(table: PortableTable, raw: string) {
  switch (table) {
    case "sessions": return checkSessions(raw);
    case "files_favorites": case "file_share_links": case "files_trash_entries": return checkFilePaths(table, raw);
    case "files_local_shares": case "files_network_shares": return checkShares(table, raw);
    case "file_versions": return checkHistory(raw);
    case "app_stacks": return checkStack(raw);
    case "photos": case "photo_embeddings": case "photo_faces": return checkPhotos(table, raw);
  }
}

/** Caller must validate actual destination photo/thumbnail data and model
 * compatibility, using authenticated manifest and local model identity. The
 * adapter cannot infer that from DB rows. No implicit success or reset of
 * embeddings/face identities, which could lose existing album/grouping data. */
export type PhotoCompatibilityCheck = (request:
  { kind: "photo"; id: string; path: string; thumbnail: boolean; missing: boolean } |
  { kind: "model"; vector: "face" | "clip"; dimensions: number }) => Promise<void>;
async function checkPhotoCompatibility(table: PortableTable, raw: string, verify?: PhotoCompatibilityCheck) {
  if (table !== "photos" && table !== "photo_embeddings" && table !== "photo_faces") return;
  if (!verify) conflict();
  const row = JSON.parse(raw);
  if (table === "photos") await verify({ kind: "photo", id: row.id, path: row.path, thumbnail: row.has_thumb, missing: row.missing_since !== null });
  else await verify({ kind: "model", vector: table === "photo_faces" ? "face" : "clip", dimensions: (table === "photo_faces" ? row.embedding : row.clip).length });
}

function sealChunks(sealer: Sealer, base: string, raw: string): SecretEnvelope[] {
  const source = Buffer.from(raw, "utf8");
  const envelopes: SecretEnvelope[] = [];
  for (let offset = 0; offset < source.length;) {
    let end = Math.min(offset + MAX_ROW_BYTES, source.length);
    // Keep UTF-8 codepoints intact without base64 expansion or unbounded buffering.
    while (end < source.length && (source[end] & 0xc0) === 0x80) end--;
    envelopes.push(sealer.seal(base + ":" + envelopes.length, source.subarray(offset, end).toString("utf8")));
    offset = end;
  }
  return envelopes;
}
function openChunks(opener: Opener, base: string, record: PortableTableRow, spec: Spec): string {
  const limit = spec.maxBytes ?? MAX_PORTABLE_ROW_BYTES;
  if (!Array.isArray(record.envelopes) || !record.envelopes.length || record.envelopes.length > Math.ceil(limit / (MAX_ROW_BYTES - 3))) conflict();
  let raw = "", size = 0;
  for (const [index, envelope] of record.envelopes.entries()) {
    const part = opener.open(base + ":" + index, envelope);
    size += Buffer.byteLength(part);
    if (!part.length || size > limit) conflict();
    raw += part;
  }
  return raw;
}
// Only credential-specific schemas without arbitrary-precision numeric
// values undergo JSON reserialization. Other rows preserve exact SQL JSON.
function normalizeStackStatus(raw: string): string {
  // A transient install/update/uninstall status must not block copying
  // or arrive stuck on the backup: it settles to installed (compose
  // present) or error, and activation reconciles real container state.
  const row = JSON.parse(raw) as Record<string, unknown>;
  if (!["installing", "updating", "uninstalling"].includes(String(row.status))) return raw;
  row.status = row.compose_path ? "installed" : "error";
  return JSON.stringify(row);
}
function rewrap(raw: string, spec: Spec, direction: "export" | "restore", table?: PortableTable) {
  if (table === "app_stacks") return normalizeStackStatus(raw);
  if (!spec.secretGroups) return raw;
  const row = JSON.parse(raw) as Record<string, unknown>;
  for (const { prefix, required } of spec.secretGroups) {
    const c = prefix + "_ciphertext", i = prefix + "_iv", t = prefix + "_tag";
    const cipher = row[c], iv = row[i], tag = row[t];
    if (cipher === null && iv === null && tag === null && !required) continue;
    if (typeof cipher !== "string" || !cipher.length) conflict();
    if (direction === "export") {
      if (typeof iv !== "string" || !iv.length || typeof tag !== "string" || !tag.length) conflict();
      const plain = decryptSecret({ ciphertext: cipher, iv, tag });
      if (!plain || Buffer.byteLength(plain) > 16 * 1024) conflict();
      row[c] = plain; row[i] = null; row[t] = null;
    } else {
      if (iv !== null || tag !== null || Buffer.byteLength(cipher) > 16 * 1024) conflict();
      const encoded = encryptSecret(cipher);
      row[c] = encoded.ciphertext; row[i] = encoded.iv; row[t] = encoded.tag;
    }
  }
  return JSON.stringify(row);
}
function ordered(previous: string[] | undefined, current: string[]) {
  if (!previous) return;
  for (let i = 0; i < current.length; i++) {
    const cmp = Buffer.compare(Buffer.from(previous[i]), Buffer.from(current[i]));
    if (cmp < 0) return;
    if (cmp > 0) conflict();
  }
  conflict();
}
function hashFor(table: PortableTable) {
  return createHash("sha256").update(JSON.stringify(["homeio-ha-portable-table-v3", table]) + "\n");
}
function recordBytes(record: PortableTableRow) { return JSON.stringify([record.keyDigest, record.envelopes]) + "\n"; }

/** Explicit reviewed data-table allowlist only. One bounded PostgreSQL cursor within
 * the common read-only snapshot, fixed SQL identifiers from the local spec.
 * Preserve raw JSON text (including arbitrary-precision JSON numeric values).
 */
export async function exportPortableTable(options: {
  client: Client; table: PortableTable; sealer: Sealer; signal: AbortSignal;
  emit: (row: PortableTableRow) => Promise<void>;
}): Promise<TableSnapshot> {
  const { client, table, sealer, signal, emit } = options;
  try {
    const spec = approved(table);
    await transactionMode(client, true);
    const columns = spec.columns.join(", ");
    const order = spec.keys.map(key => key + ' COLLATE "C"').join(", ");
    await client.query(`DECLARE homeio_ha_shared_cursor NO SCROLL CURSOR FOR
      SELECT CASE WHEN octet_length(to_jsonb(r)::text) <= ${spec.maxBytes ?? MAX_PORTABLE_ROW_BYTES} THEN to_jsonb(r)::text END AS row
      FROM (SELECT ${columns} FROM public.${table}${spec.filter ? " WHERE " + spec.filter : ""}) r ORDER BY ${order}`);
    const hash = hashFor(table);
    let previous: string[] | undefined, rows = 0;
    for (;;) {
      signal.throwIfAborted();
      const page = await client.query<{ row: string | null }>(`FETCH FORWARD 4 FROM homeio_ha_shared_cursor`);
      if (!page.rows.length) break;
      for (const item of page.rows) {
        signal.throwIfAborted();
        const keys = rowKeys(item.row, spec);
        ordered(previous, keys);
        if (++rows > (spec.maxRows ?? MAX_ROWS)) conflict();
        checkContent(table, item.row!);
        const keyDigest = digestKeys(keys);
        const record = { keyDigest, envelopes: sealChunks(sealer, label(table, keyDigest), rewrap(item.row!, spec, "export", table)) };
        hash.update(recordBytes(record));
        await emit(record);
        previous = keys;
      }
    }
    await client.query("CLOSE homeio_ha_shared_cursor");
    return { table, rows, digest: hash.digest("hex") };
  } catch { return conflict(); } // Caller rolls back common source snapshot on failure.
}

/** Exact reviewed columns; insert into an empty, marked staging table only.
 * Existing FK constraints enforce dependency order, not disabled triggers.
 * Templates and notices remain inert, MCP last-use cleared; scheduled jobs
 * and auto-heal stay disabled until the separately fenced activation plan
 * reconciles their desired state from the authenticated sealed snapshot.
 * Any failed row/digest rolls back the complete staging transaction.
 */
export async function restorePortableTable(options: {
  client: Client; table: PortableTable; checkpointId: string; localNonce: string; opener: Opener;
  records: AsyncIterable<PortableTableRow>; expected: TableSnapshot; signal: AbortSignal;
  verifyPhotoCompatibility?: PhotoCompatibilityCheck; verifyStackCompatibility?: StackCompatibilityCheck;
}) {
  const { client, table, checkpointId, localNonce, opener, records, expected, signal } = options;
  try {
    const spec = approved(table);
    if (expected.table !== table || !Number.isSafeInteger(expected.rows) || expected.rows < 0 ||
        expected.rows > (spec.maxRows ?? MAX_ROWS) || !/^[a-f0-9]{64}$/.test(expected.digest)) conflict();
    await assertStagingDatabase(client, checkpointId, localNonce);
    if ((await client.query(`SELECT 1 FROM public.${table} LIMIT 1`)).rows.length) conflict();
    const columns = spec.columns.join(", ");
    const projection = spec.columns.map(column => spec.reset?.[column] ?? column).join(", ");
    const hash = hashFor(table);
    let previous: string[] | undefined, rows = 0;
    for await (const record of records) {
      signal.throwIfAborted();
      if (typeof record.keyDigest !== "string" || !/^[a-f0-9]{64}$/.test(record.keyDigest)) conflict();
      const raw = openChunks(opener, label(table, record.keyDigest), record, spec);
      const keys = rowKeys(raw, spec);
      if (digestKeys(keys) !== record.keyDigest) conflict();
      checkContent(table, raw);
      await checkPhotoCompatibility(table, raw, options.verifyPhotoCompatibility);
      const mappedRaw = await checkStackCompatibility(table, raw, options.verifyStackCompatibility);
      ordered(previous, keys);
      if (++rows > expected.rows) conflict();
      hash.update(recordBytes(record));
      await client.query(`INSERT INTO public.${table} (${columns}) SELECT ${projection}
        FROM jsonb_populate_record(NULL::public.${table}, $1::jsonb)`, [rewrap(mappedRaw, spec, "restore", table)]);
      previous = keys;
    }
    signal.throwIfAborted();
    if (rows !== expected.rows || hash.digest("hex") !== expected.digest) conflict();
    return expected;
  } catch {
    await client.query("ROLLBACK").catch(() => undefined);
    return conflict();
  }
}
