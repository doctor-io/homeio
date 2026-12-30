import "server-only";

import { z } from "zod";
import { stagingDatabaseName } from "./database-stage-guard";
import { ClusterStateError } from "./state";

/**
 * Fenced activation of a verified staged checkpoint. Only called after
 * promotion is durable on this node. The previous production database is
 * renamed aside and preserved (divergence recovery), never dropped. Any
 * failure leaves the node primary-but-not-serving; ownership never hands
 * back automatically.
 */
function conflict(): never { throw new ClusterStateError("conflict"); }

const databaseName = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/);

export type ActivationQuery = (
  sql: string, params?: unknown[],
) => Promise<{ rows: Array<Record<string, unknown>> }>;

/**
 * Swap staged DB into production by rename, preserving the old database as
 * `<production>_pre_ha_<checkpoint-prefix>`. Requires a connection to a
 * maintenance database (e.g. `postgres`) with rights to terminate backends
 * and rename; identifiers are strictly validated, never peer-supplied.
 */
export async function activateStagedDatabase(options: {
  query: ActivationQuery;
  checkpointId: string;
  productionDatabase: string;
  /** Checkpoint id read from the stage marker via the stage pool itself
   * (PostgreSQL cannot query another database's schema). */
  verifiedMarkerCheckpointId: string;
}): Promise<{ preservedDatabase: string; stageDatabase: string }> {
  const production = databaseName.parse(options.productionDatabase);
  const stage = stagingDatabaseName(options.checkpointId);
  const preserved = `${production}_pre_ha_${options.checkpointId.replaceAll("-", "").slice(0, 12)}`;
  databaseName.parse(preserved);
  if (production === stage || preserved === stage) conflict();

  const existing = await options.query(
    "SELECT datname AS name FROM pg_database WHERE datname = ANY($1::text[])",
    [[production, stage, preserved]],
  );
  const names = new Set(existing.rows.map(row => String(row.name)));
  if (!names.has(stage)) conflict();
  if (names.has(preserved)) conflict();

  if (options.verifiedMarkerCheckpointId !== options.checkpointId) conflict();

  for (const name of [production, stage]) {
    if (!names.has(name)) continue;
    await options.query(
      "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()",
      [name],
    );
  }
  if (names.has(production)) {
    await options.query(`ALTER DATABASE "${production}" RENAME TO "${preserved}"`);
  }
  try {
    await options.query(`ALTER DATABASE "${stage}" RENAME TO "${production}"`);
  } catch (error) {
    // Best-effort rollback of the rename only; if this also fails the node
    // stays not-serving with both databases preserved for manual recovery.
    if (names.has(production)) {
      await options.query(`ALTER DATABASE "${preserved}" RENAME TO "${production}"`)
        .catch(() => undefined);
    }
    throw error;
  }
  return { preservedDatabase: preserved, stageDatabase: stage };
}

/** Activate Cloudflare app ingress from the staged desired state. The token
 * is read from local settings (re-encrypted with this node's key during
 * staging); desired-enabled without a token fails closed. */
export async function activateIngress(desired: {
  enabled: boolean; domain: string | null;
}): Promise<"activated" | "left-disabled"> {
  if (!desired.enabled) return "left-disabled";
  const [{ getCloudflareTunnelConfig }, { activateCloudflareTunnel }] = await Promise.all([
    import("@/lib/server/modules/integrations/cloudflare-tunnel-config"),
    import("@/lib/server/modules/integrations/cloudflare-tunnel-service"),
  ]);
  const config = await getCloudflareTunnelConfig();
  if (!config.token) conflict();
  if (desired.domain && config.domain && desired.domain !== config.domain) conflict();
  await activateCloudflareTunnel(config.token);
  return "activated";
}
