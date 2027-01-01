import "server-only";

import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { assertDataPolicyCoverage } from "./data-policy";
import { ClusterStateError } from "./state";

const MAX_ROWS = 2048;
const MAX_FACT_BYTES = 8 * 1024;

// Fixed catalog reads only. No application rows, connection secrets, dynamic
// table identifiers or remote SQL. An unexpected public relation blocks HA.
const COLUMNS = `
  SELECT "table", "column", kind, persistence,
    CASE WHEN octet_length(fact) <= ${MAX_FACT_BYTES} THEN fact END AS fact
  FROM (
  SELECT c.relname AS "table", a.attname AS "column",
         c.relkind AS kind, c.relpersistence AS persistence,
         jsonb_build_array(a.attnum, format_type(a.atttypid, a.atttypmod),
           a.attnotnull, a.attidentity, a.attgenerated, co.collname, cn.nspname,
           pg_get_expr(d.adbin, d.adrelid), c.relrowsecurity, c.relforcerowsecurity)::text AS fact
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
  LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
  LEFT JOIN pg_collation co ON co.oid = a.attcollation
  LEFT JOIN pg_namespace cn ON cn.oid = co.collnamespace
  WHERE n.nspname = 'public' AND c.relkind IN ('r','p','f','v','m')
  ) attributes LIMIT ${MAX_ROWS + 1}
`;

const FACTS = `
  SELECT CASE WHEN octet_length(fact) <= ${MAX_FACT_BYTES} THEN fact END AS fact FROM (
    SELECT jsonb_build_array('database', current_setting('server_version_num')::int / 10000,
      pg_encoding_to_char(encoding), datcollate, datctype, datlocprovider,
      to_jsonb(d)->>'daticulocale', to_jsonb(d)->>'datlocale', datcollversion,
      pg_database_collation_actual_version(oid))::text AS fact
      FROM pg_database d WHERE datname = current_database()
    UNION ALL
    SELECT jsonb_build_array('extension', e.extname, e.extversion, n.nspname)::text
      FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
    UNION ALL
    SELECT jsonb_build_array('constraint', c.relname, k.conname, pg_get_constraintdef(k.oid),
      k.convalidated, k.condeferrable, k.condeferred)::text
      FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public'
    UNION ALL
    SELECT jsonb_build_array('index', c.relname, pg_get_indexdef(i.indexrelid),
      i.indisvalid, i.indisready)::text
      FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public'
    UNION ALL
    SELECT jsonb_build_array('trigger', c.relname, t.tgname, t.tgenabled,
      pg_get_triggerdef(t.oid))::text
      FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND NOT t.tgisinternal
    UNION ALL
    SELECT jsonb_build_array('migration', hash, created_at)::text
      FROM drizzle.__drizzle_migrations
  ) items LIMIT ${MAX_ROWS + 1}
`;

type Column = { table: string; column: string; kind: string; persistence: string; fact: string };
type Fact = { fact: string };

function bounded(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && Buffer.byteLength(value) <= MAX_FACT_BYTES;
}

function catalogFingerprint(columns: Column[], facts: Fact[]) {
  if (!columns.length || columns.length > MAX_ROWS || !facts.length || facts.length > MAX_ROWS) {
    throw new ClusterStateError("conflict", "database-inventory-conflict");
  }
  const inventory = new Map<string, string[]>();
  const entries: string[] = [];
  for (const row of columns) {
    if (!bounded(row.table) || !bounded(row.column) || !bounded(row.fact) ||
        row.kind !== "r" || row.persistence !== "p") throw new ClusterStateError("conflict", "database-inventory-conflict");
    const names = inventory.get(row.table) ?? [];
    names.push(row.column);
    inventory.set(row.table, names);
    entries.push(JSON.stringify(["column", row.table, row.column, row.fact]));
  }
  assertDataPolicyCoverage([...inventory].map(([name, columns]) => ({ name, columns })));
  let databaseFacts = 0, migrations = 0;
  for (const row of facts) {
    if (!bounded(row.fact)) throw new ClusterStateError("conflict", "database-inventory-conflict");
    const parsed: unknown = JSON.parse(row.fact);
    if (!Array.isArray(parsed)) throw new ClusterStateError("conflict", "database-inventory-conflict");
    if (parsed[0] === "database") databaseFacts++;
    if (parsed[0] === "migration") migrations++;
    entries.push(JSON.stringify(["catalog", row.fact]));
  }
  if (databaseFacts !== 1 || migrations === 0) throw new ClusterStateError("conflict", "database-inventory-conflict");
  // Row order and database-local OIDs must never enter the fingerprint.
  // Limit total memory by row count and per-fact byte bounds.
  entries.sort();
  const hash = createHash("sha256").update("homeio-ha-database-catalog-v1\n");
  for (const entry of entries) hash.update(entry + "\n");
  return { digest: hash.digest("hex"), tables: inventory.size, columns: columns.length };
}

/** Caller already holds the consistent transaction and trusted local DB. */
export async function readHaDatabaseCatalog(client: Pick<PoolClient, "query">) {
  const columns = await client.query<Column>(COLUMNS);
  const facts = await client.query<Fact>(FACTS);
  return catalogFingerprint(columns.rows, facts.rows);
}

/** Read-only compatibility inventory, not a replication or restore grant.
 * Call using the existing trusted local pool, never a peer-supplied DSN.
 * Two compatible fingerprints still require explicit data adapters, a
 * quiesced source and an independently validated isolated restore.
 * Legacy databases without a migration ledger block rather than guess.
 */
export async function inspectHaDatabase(pool: Pick<Pool, "connect">) {
  const client = await pool.connect().catch(() => { throw new ClusterStateError("conflict", "database-inventory-conflict"); });
  let failed = true;
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await client.query("SET LOCAL statement_timeout = '10s'");
    await client.query("SET LOCAL lock_timeout = '2s'");
    await client.query("SET LOCAL search_path = pg_catalog");
    const result = await readHaDatabaseCatalog(client);
    await client.query("COMMIT");
    failed = false;
    return result;
  } catch {
    // Never expose SQL errors that could contain catalog expressions,
    // credentials, host names, object names or server configuration.
    await client.query("ROLLBACK").catch(() => undefined);
    throw new ClusterStateError("conflict", "database-inventory-conflict");
  } finally {
    client.release(failed);
  }
}
