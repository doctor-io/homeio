import "server-only";
import type { PoolClient } from "pg";
import { z } from "zod";
import { ClusterStateError } from "./state";
type Client = Pick<PoolClient, "query">;
function conflict(reason = "stage-database-guard-conflict"): never {
  throw new ClusterStateError("conflict", reason);
}
export async function transactionMode(client: Client, readonly: boolean) {
  const result = await client.query<{ isolation: string; readonly: string }>(
    "SELECT current_setting('transaction_isolation') AS isolation, current_setting('transaction_read_only') AS readonly");
  if (result.rows[0]?.isolation !== "repeatable read" || result.rows[0]?.readonly !== (readonly ? "on" : "off")) conflict();
}

export function stagingDatabaseName(checkpointId: string) {
  const parsed = z.uuid().safeParse(checkpointId);
  if (!parsed.success || parsed.data !== parsed.data.toLowerCase()) conflict();
  return "homeio_ha_stage_" + parsed.data.replaceAll("-", "");
}

export async function assertStagingDatabase(client: Client, checkpointId: string, localNonce: string) {
  if (!/^[a-f0-9]{64}$/.test(localNonce)) conflict();
  await transactionMode(client, false);
  const database = await client.query<{ name: string }>("SELECT current_database() AS name");
  if (database.rows[0]?.name !== stagingDatabaseName(checkpointId)) conflict();
  const marker = await client.query<{ checkpoint_id: string; nonce: string }>(
    "SELECT checkpoint_id, nonce FROM homeio_ha_stage.marker LIMIT 2");
  if (marker.rows.length !== 1 || marker.rows[0].checkpoint_id !== checkpointId ||
      marker.rows[0].nonce !== localNonce) conflict();
}
