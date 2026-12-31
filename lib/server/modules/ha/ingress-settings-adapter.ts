import "server-only";

import type { PoolClient } from "pg";
import { z } from "zod";
import { decryptSecret, encryptSecret } from "@/lib/server/modules/files/secrets";
import type { createSecretOpener, createSecretSealer, SecretEnvelope } from "./secret-envelope";
import { transactionMode, assertStagingDatabase } from "./database-stage-guard";
import { ClusterStateError } from "./state";

type Client = Pick<PoolClient, "query">;
type Sealer = Pick<Awaited<ReturnType<typeof createSecretSealer>>, "seal">;
type Opener = Pick<Awaited<ReturnType<typeof createSecretOpener>>, "open">;
const label = "settings:shared-cloudflare-v1";
const object = z.record(z.string(), z.unknown());
const nullable = z.string().min(1).max(16 * 1024).nullable();
const domain = z.string().min(1).max(253).refine(value =>
  value === value.toLowerCase() && value.split(".").every(part =>
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))).nullable();
const common = {
  appearance_json: object, do_not_disturb: z.boolean(), quiet_hours_json: object,
  cloudflare_tunnel_enabled: z.boolean(), cloudflare_tunnel_domain: domain,
};
const storedSchema = z.strictObject({
  ...common,
  cloudflare_tunnel_token_ciphertext: nullable, cloudflare_tunnel_token_iv: nullable, cloudflare_tunnel_token_tag: nullable,
  cloudflare_api_token_ciphertext: nullable, cloudflare_api_token_iv: nullable, cloudflare_api_token_tag: nullable,
});
const portableSchema = z.strictObject({ ...common, tunnelToken: nullable, apiToken: nullable });
type Portable = z.infer<typeof portableSchema>;

function conflict(reason = "ingress-restore-conflict"): never {
  throw new ClusterStateError("conflict", reason);
}
function decode(ciphertext: string | null, iv: string | null, tag: string | null) {
  if (ciphertext === null && iv === null && tag === null) return null;
  if (!ciphertext || !iv || !tag) conflict();
  return decryptSecret({ ciphertext, iv, tag });
}
function ready(input: Portable) {
  if (input.cloudflare_tunnel_enabled && (!input.cloudflare_tunnel_domain || !input.tunnelToken)) conflict();
}

/** Export only reviewed shared UI preferences and desired Cloudflare config
 * atomically from the caller's consistent read-only database snapshot. No
 * node-local identity or other mixed settings fields included. Tokens are
 * rewrapped to the recipient's key, never sent as source-key ciphertext.
 */
export async function exportIngressSettings(client: Client, sealer: Sealer, signal: AbortSignal) {
  try {
    signal.throwIfAborted();
    await transactionMode(client, true);
    const result = await client.query<{ row: unknown }>(`
      SELECT CASE WHEN octet_length(to_jsonb(s)::text) <= 65536 THEN to_jsonb(s) END AS row
      FROM (SELECT appearance_json, do_not_disturb, quiet_hours_json,
        cloudflare_tunnel_enabled, cloudflare_tunnel_domain,
        cloudflare_tunnel_token_ciphertext, cloudflare_tunnel_token_iv, cloudflare_tunnel_token_tag,
        cloudflare_api_token_ciphertext, cloudflare_api_token_iv, cloudflare_api_token_tag
        FROM public.settings WHERE id = 'singleton') s`);
    if (result.rows.length !== 1) conflict();
    const stored = storedSchema.parse(result.rows[0].row);
    const portable = portableSchema.parse({
      appearance_json: stored.appearance_json, do_not_disturb: stored.do_not_disturb, quiet_hours_json: stored.quiet_hours_json,
      cloudflare_tunnel_enabled: stored.cloudflare_tunnel_enabled, cloudflare_tunnel_domain: stored.cloudflare_tunnel_domain,
      tunnelToken: decode(stored.cloudflare_tunnel_token_ciphertext, stored.cloudflare_tunnel_token_iv, stored.cloudflare_tunnel_token_tag),
      apiToken: decode(stored.cloudflare_api_token_ciphertext, stored.cloudflare_api_token_iv, stored.cloudflare_api_token_tag),
    });
    ready(portable);
    signal.throwIfAborted();
    return sealer.seal(label, JSON.stringify(portable));
  } catch { return conflict(); }
}

function encode(plain: string | null) {
  return plain ? encryptSecret(plain) : { ciphertext: null, iv: null, tag: null };
}

/** Restore only into independently provisioned marked staging database.
 * Preserve the local settings row and every nonselected column; tunnel flag
 * ALWAYS false on staging, even when source desired ingress is enabled.
 * Return desired state (nonsecret) for a separately fenced promotion step.
 * No process starts, Cloudflare API calls or writes to live target settings.
 */
export async function restoreIngressSettings(options: {
  client: Client; checkpointId: string; localNonce: string; opener: Opener;
  envelope: SecretEnvelope; signal: AbortSignal;
}) {
  const { client, checkpointId, localNonce, opener, envelope, signal } = options;
  try {
    signal.throwIfAborted();
    await assertStagingDatabase(client, checkpointId, localNonce);
    const desired = portableSchema.parse(JSON.parse(opener.open(label, envelope)));
    ready(desired);
    const token = encode(desired.tunnelToken), api = encode(desired.apiToken);
    const result = await client.query(`
      UPDATE public.settings SET appearance_json=$1::jsonb, do_not_disturb=$2, quiet_hours_json=$3::jsonb,
        cloudflare_tunnel_enabled=false, cloudflare_tunnel_domain=$4,
        cloudflare_tunnel_token_ciphertext=$5, cloudflare_tunnel_token_iv=$6, cloudflare_tunnel_token_tag=$7,
        cloudflare_api_token_ciphertext=$8, cloudflare_api_token_iv=$9, cloudflare_api_token_tag=$10
      WHERE id = 'singleton'`, [
      JSON.stringify(desired.appearance_json), desired.do_not_disturb, JSON.stringify(desired.quiet_hours_json),
      desired.cloudflare_tunnel_domain, token.ciphertext, token.iv, token.tag, api.ciphertext, api.iv, api.tag,
    ]);
    if (result.rowCount !== 1) conflict();
    signal.throwIfAborted();
    return { tunnelDesiredEnabled: desired.cloudflare_tunnel_enabled, domain: desired.cloudflare_tunnel_domain };
  } catch {
    await client.query("ROLLBACK").catch(() => undefined);
    return conflict();
  }
}
