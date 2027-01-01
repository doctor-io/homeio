import "server-only";

import { ClusterStateError } from "./state";

type Disposition = "shared" | "local" | "adapter" | "derived";
type TablePolicy = { disposition: Disposition; columns: string };

/**
 * Classification, NOT a copy/restore allowlist. "shared" still requires a
 * verified consistent checkpoint, role guards and FK-safe application.
 * "adapter" must have explicit field mapping, secret handling, quiescence and
 * activation rules before it can participate. "local" is never imported from
 * another host. "derived" is regenerated; it is not copied as live state.
 *
 * Exact column inventories deliberately fail closed when schema changes.
 */
const tables: Readonly<Record<string, TablePolicy>> = Object.freeze({
  apps: { disposition: "derived", columns: "id name status updated_at" },
  users: { disposition: "adapter", columns: "id username password_hash created_at totp_secret totp_enabled totp_backup_codes totp_enrolled_at tour_seen_at password_changed_at" },
  sessions: { disposition: "adapter", columns: "id user_id expires_at created_at user_agent ip last_seen_at locked_at" },
  sign_in_events: { disposition: "local", columns: "id at username ip user_agent outcome" },
  app_stacks: { disposition: "adapter", columns: "app_id template_name stack_name compose_path status web_ui_port web_ui_url tunnel_subdomain public_access public_rate_limit app_data_root env_json display_name icon_url installed_at updated_at is_up_to_date last_update_check local_digest remote_digest" },
  app_operations: { disposition: "local", columns: "id app_id action status progress_percent current_step error_message started_at finished_at updated_at" },
  custom_store_apps: { disposition: "adapter", columns: "app_id name icon_url web_ui_url source_type source_text compose_content repository_url source_url source_ref source_checksum last_imported_at created_at updated_at" },
  app_health: { disposition: "adapter", columns: "app_id restart_policy max_restarts window_minutes state restart_count window_started_at last_transition_at muted_until created_at updated_at" },
  container_customizations: { disposition: "adapter", columns: "container_name display_name icon_url dashboard_url updated_at" },
  desktop_links: { disposition: "shared", columns: "id name url icon_url created_at" },
  files_network_shares: { disposition: "adapter", columns: "id host share username password_ciphertext password_iv password_tag mount_path created_at updated_at" },
  file_share_links: { disposition: "adapter", columns: "token path expires_at password_hash allow_download created_at" },
  files_local_shares: { disposition: "adapter", columns: "id share_name source_path shared_path created_at updated_at" },
  notifications: { disposition: "adapter", columns: "id title body kind category read created_at" },
  scheduled_tasks: { disposition: "adapter", columns: "id label task_type task_config cron_expression enabled last_run_at last_run_status last_run_output next_run_at created_at updated_at" },
  scheduled_task_executions: { disposition: "local", columns: "id task_id status output started_at duration_ms" },
  settings: { disposition: "adapter", columns: "id appearance_json updated_at google_client_id google_client_secret_ciphertext google_client_secret_iv google_client_secret_tag google_redirect_uri tailscale_tailnet tailscale_api_key_ciphertext tailscale_api_key_iv tailscale_api_key_tag onboarding_state onboarding_step onboarding_completed_at timezone default_storage_root cloudflare_tunnel_enabled cloudflare_tunnel_domain cloudflare_tunnel_token_ciphertext cloudflare_tunnel_token_iv cloudflare_tunnel_token_tag cloudflare_api_token_ciphertext cloudflare_api_token_iv cloudflare_api_token_tag telemetry_enabled telemetry_instance_id do_not_disturb wake_devices_json quiet_hours_json terminal_account smtp_json smtp_password_secret webhooks_secret push_devices_secret offsite_json offsite_password_secret domains_json photos_ml_enabled apps_auto_update mcp_enabled remote_access_json remote_access_token_secret remote_access_account_secret vpn_json update_channel" },
  files_google_drive_tokens: { disposition: "adapter", columns: "id email display_name access_token_ciphertext access_token_iv access_token_tag refresh_token_ciphertext refresh_token_iv refresh_token_tag expires_at created_at updated_at" },
  files_trash_entries: { disposition: "adapter", columns: "id trash_path original_path deleted_at" },
  files_favorites: { disposition: "adapter", columns: "user_id paths updated_at" },
  file_history_preferences: { disposition: "shared", columns: "user_id settings" },
  file_versions: { disposition: "adapter", columns: "id user_id path captured_at size_bytes stored_bytes digest payload" },
  pairing_codes: { disposition: "local", columns: "id code_hash user_id expires_at claimed_at claimed_ip created_at" },
  mcp_keys: { disposition: "adapter", columns: "id name key_hash key_hint scope created_at last_used_at" },
  mcp_activity: { disposition: "local", columns: "id key_id tool detail at" },
  photos: { disposition: "adapter", columns: "id path size_bytes mtime taken_at width height is_video lat lon place camera exposure favorite has_thumb ml_done indexed_at missing_since" },
  photo_albums: { disposition: "shared", columns: "id name cover_photo_id created_at" },
  photo_album_items: { disposition: "shared", columns: "album_id photo_id added_at" },
  photo_embeddings: { disposition: "adapter", columns: "photo_id clip" },
  photo_people: { disposition: "shared", columns: "id name hidden cover_face_id created_at" },
  photo_faces: { disposition: "adapter", columns: "id photo_id person_id x1 y1 x2 y2 score embedding" },
});

/** Mixed settings require field-by-field review. Secret groups are adapters,
 * never independent copies of ciphertext/IV/tag or the host's env file.
 * Ingress/schedulers use desired state only after verified ownership. */
const settingsGroups: Readonly<Record<Disposition, readonly string[]>> = {
  shared: [
    "appearance_json", "do_not_disturb", "quiet_hours_json",
  ],
  local: [
    "tailscale_tailnet", "tailscale_api_key_ciphertext", "tailscale_api_key_iv", "tailscale_api_key_tag",
    "onboarding_state", "onboarding_step", "onboarding_completed_at", "telemetry_enabled", "telemetry_instance_id",
    "default_storage_root", "terminal_account", "vpn_json", "update_channel",
  ],
  derived: ["updated_at"],
  adapter: [
    "id", "google_client_id", "google_client_secret_ciphertext", "google_client_secret_iv",
    "google_client_secret_tag", "google_redirect_uri", "timezone", "cloudflare_tunnel_enabled",
    "cloudflare_tunnel_domain", "cloudflare_tunnel_token_ciphertext", "cloudflare_tunnel_token_iv",
    "cloudflare_tunnel_token_tag", "cloudflare_api_token_ciphertext", "cloudflare_api_token_iv",
    "cloudflare_api_token_tag", "wake_devices_json", "smtp_json", "smtp_password_secret",
    "webhooks_secret", "push_devices_secret", "offsite_json", "offsite_password_secret",
    "domains_json", "photos_ml_enabled", "apps_auto_update", "mcp_enabled", "remote_access_json",
    "remote_access_token_secret", "remote_access_account_secret",
  ],
};

type Inventory = { name: string; columns: readonly string[] };
function exact(expected: readonly string[], actual: readonly string[]): boolean {
  const actualSet = new Set(actual);
  return expected.length === actual.length && actualSet.size === actual.length &&
    new Set(expected).size === expected.length && expected.every(value => actualSet.has(value));
}

/** Caller must inventory actual application schema through a trusted DB
 * collector, not peer-supplied names. This checks names only; types, FK,
 * indexes, schema migration version and adapter compatibility are additional
 * required checks before a replication transaction. Never interpolate names
 * into SQL or construct an unvalidated dynamic copy query. */
export function assertDataPolicyCoverage(inventory: readonly Inventory[]): void {
  if (!exact(Object.keys(tables), inventory.map(table => table.name))) throw new ClusterStateError("conflict", "database-policy-conflict");
  for (const table of inventory) {
    if (!exact(tables[table.name].columns.split(" "), table.columns)) throw new ClusterStateError("conflict", "database-policy-conflict");
  }
  if (!exact(tables.settings.columns.split(" "), Object.values(settingsGroups).flat())) {
    throw new ClusterStateError("conflict", "database-policy-conflict");
  }
}

export function tableDisposition(table: string): Disposition {
  if (!Object.hasOwn(tables, table)) throw new ClusterStateError("invalid");
  return tables[table].disposition;
}

export function settingDisposition(column: string): Disposition {
  for (const [disposition, columns] of Object.entries(settingsGroups)) {
    if (columns.includes(column)) return disposition as Disposition;
  }
  throw new ClusterStateError("invalid");
}

/** Every portable table, excluding node-local and derived state. */
export function assertPortableAdapterCoverage(names: readonly string[]) {
  const expected = Object.entries(tables).filter(([, policy]) => policy.disposition === "adapter" || policy.disposition === "shared").map(([name]) => name);
  if (!exact(expected, names)) throw new ClusterStateError("conflict", "database-policy-conflict");
}
