import "server-only";

import type { PoolClient } from "pg";
import { z } from "zod";
import { decryptSecret, encryptSecret } from "@/lib/server/modules/files/secrets";
import type { createSecretOpener, createSecretSealer, SecretEnvelope } from "./secret-envelope";
import { assertStagingDatabase, transactionMode } from "./database-stage-guard";
import { ClusterStateError } from "./state";

type Client = Pick<PoolClient, "query">;
type Sealer = Pick<Awaited<ReturnType<typeof createSecretSealer>>, "seal">;
type Opener = Pick<Awaited<ReturnType<typeof createSecretOpener>>, "open">;
const label = "settings:integrations-v1";
const nullable = z.string().min(1).max(64 * 1024).nullable();
const object = z.record(z.string(), z.unknown());
const fields = {
  google_client_id: nullable, google_redirect_uri: nullable, timezone: nullable,
  wake_devices_json: z.array(object), smtp_json: object, offsite_json: object, domains_json: z.array(object),
  photos_ml_enabled: z.boolean(), apps_auto_update: z.boolean(), mcp_enabled: z.boolean(), remote_access_json: object,
};
const secrets = {
  smtp_password_secret: nullable, webhooks_secret: nullable, push_devices_secret: nullable, offsite_password_secret: nullable,
  remote_access_token_secret: nullable, remote_access_account_secret: nullable,
};
const stored = z.strictObject({ ...fields, ...secrets,
  google_client_secret_ciphertext: nullable, google_client_secret_iv: nullable, google_client_secret_tag: nullable });
const portable = z.strictObject({ ...fields, ...secrets, googleClientSecret: nullable });
const encrypted = z.strictObject({ ciphertext: z.string().min(1), iv: z.string().min(1), tag: z.string().min(1) });
type Portable = z.infer<typeof portable>;
function conflict(reason = "integration-restore-conflict"): never {
  throw new ClusterStateError("conflict", reason);
}
function unwrap(value: string | null) {
  if (value === null) return null;
  const plain = decryptSecret(encrypted.parse(JSON.parse(value)));
  if (!plain) conflict();
  return plain;
}
function wrap(value: string | null) {
  return value === null ? null : JSON.stringify(encryptSecret(value));
}
function googleSecret(ciphertext: string | null, iv: string | null, tag: string | null) {
  if (ciphertext === null && iv === null && tag === null) return null;
  if (!ciphertext || !iv || !tag) conflict();
  const plain = decryptSecret({ ciphertext, iv, tag });
  if (!plain) conflict();
  return plain;
}
function assertReady(input: Portable) {
  if (Boolean(input.google_client_id) !== Boolean(input.googleClientSecret)) conflict();
  for (const value of [input.webhooks_secret, input.push_devices_secret]) {
    if (value !== null && !Array.isArray(JSON.parse(value))) conflict();
  }
  if (input.offsite_json.enabled === true &&
      (typeof input.offsite_json.shareId !== "string" || !input.offsite_json.shareId ||
        (input.offsite_json.encrypt !== false && !input.offsite_password_secret))) conflict();
  if (input.remote_access_json.name && !input.remote_access_token_secret) conflict();
}

/** Remaining reviewed settings. No node-local identity, VPN, storage, telemetry,
 * onboarding, local session secret or Tailscale settings are exported.
 * All source credentials must be readable, never silently dropped.
 */
export async function exportIntegrationSettings(client: Client, sealer: Sealer, signal: AbortSignal) {
  try {
    signal.throwIfAborted();
    await transactionMode(client, true);
    const result = await client.query<{ row: unknown }>(`
      SELECT CASE WHEN octet_length(to_jsonb(s)::text) <= 262144 THEN to_jsonb(s) END AS row
      FROM (SELECT google_client_id,google_redirect_uri,timezone,wake_devices_json,smtp_json,offsite_json,domains_json,
        photos_ml_enabled,apps_auto_update,mcp_enabled,remote_access_json,smtp_password_secret,webhooks_secret,push_devices_secret,
        offsite_password_secret,remote_access_token_secret,remote_access_account_secret,
        google_client_secret_ciphertext,google_client_secret_iv,google_client_secret_tag
        FROM public.settings WHERE id='singleton') s`);
    if (result.rows.length !== 1) conflict();
    const { google_client_secret_ciphertext: c, google_client_secret_iv: i, google_client_secret_tag: t, ...source } =
      stored.parse(result.rows[0].row);
    const desired = portable.parse({ ...source, googleClientSecret: googleSecret(c, i, t),
      smtp_password_secret: unwrap(source.smtp_password_secret), webhooks_secret: unwrap(source.webhooks_secret),
      push_devices_secret: unwrap(source.push_devices_secret), offsite_password_secret: unwrap(source.offsite_password_secret),
      remote_access_token_secret: unwrap(source.remote_access_token_secret), remote_access_account_secret: unwrap(source.remote_access_account_secret),
    });
    assertReady(desired);
    // Independent authenticated fields keep individual secret envelopes bounded.
    const envelopes = Object.fromEntries(Object.entries(desired).map(([key, value]) =>
      [key, sealer.seal(label + ":" + key, JSON.stringify(value))]));
    signal.throwIfAborted();
    return envelopes;
  } catch { return conflict(); }
}

/** Restore every reviewed setting into the isolated staging database,
 * re-encrypting secrets with this computer's key. The staging database
 * is not live and no job reads it; it becomes the live settings only
 * when a fenced switch activates the verified checkpoint, so the new
 * main computer keeps the same SMTP, webhooks, push, offsite, domains,
 * photo, auto-update, MCP and remote-access settings. No network calls
 * or host changes happen here. */
export async function restoreIntegrationSettings(options: {
  client: Client; checkpointId: string; localNonce: string; opener: Opener;
  envelopes: Record<string, SecretEnvelope>; signal: AbortSignal;
}) {
  const { client, checkpointId, localNonce, opener, envelopes, signal } = options;
  try {
    signal.throwIfAborted();
    await assertStagingDatabase(client, checkpointId, localNonce);
    const keys = Object.keys(portable.shape);
    if (Object.keys(envelopes).length !== keys.length || !keys.every(key => Object.hasOwn(envelopes, key))) conflict();
    const desired = portable.parse(Object.fromEntries(keys.map(key =>
      [key, JSON.parse(opener.open(label + ":" + key, envelopes[key]))])));
    assertReady(desired);
    const google = desired.googleClientSecret ? encryptSecret(desired.googleClientSecret) : { ciphertext: null, iv: null, tag: null };
    const result = await client.query(`
      UPDATE public.settings SET google_client_id=$1,google_redirect_uri=$2,timezone=$3,wake_devices_json=$4::jsonb,
        google_client_secret_ciphertext=$5,google_client_secret_iv=$6,google_client_secret_tag=$7,
        smtp_json=$8::jsonb,smtp_password_secret=$9,webhooks_secret=$10,push_devices_secret=$11,
        offsite_json=$12::jsonb,offsite_password_secret=$13,domains_json=$14::jsonb,
        photos_ml_enabled=$15,apps_auto_update=$16,mcp_enabled=$17,remote_access_json=$18::jsonb,
        remote_access_token_secret=$19,remote_access_account_secret=$20
      WHERE id='singleton'`, [desired.google_client_id, desired.google_redirect_uri, desired.timezone,
      JSON.stringify(desired.wake_devices_json), google.ciphertext, google.iv, google.tag,
      JSON.stringify(desired.smtp_json), wrap(desired.smtp_password_secret),
      wrap(desired.webhooks_secret), wrap(desired.push_devices_secret),
      JSON.stringify(desired.offsite_json), wrap(desired.offsite_password_secret),
      JSON.stringify(desired.domains_json), desired.photos_ml_enabled,
      desired.apps_auto_update, desired.mcp_enabled,
      JSON.stringify(desired.remote_access_json),
      wrap(desired.remote_access_token_secret),
      wrap(desired.remote_access_account_secret)]);
    if (result.rowCount !== 1) conflict();
    signal.throwIfAborted();
    return { photoModelDesired: desired.photos_ml_enabled, autoUpdateDesired: desired.apps_auto_update,
      mcpDesired: desired.mcp_enabled, offsiteDesired: desired.offsite_json.enabled === true, remoteAccessDesired: Boolean(desired.remote_access_json.name) };
  } catch {
    await client.query("ROLLBACK").catch(() => undefined);
    return conflict();
  }
}
