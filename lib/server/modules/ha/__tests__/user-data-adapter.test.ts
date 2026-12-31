import { randomUUID, randomBytes } from "node:crypto";
import { mkdtemp, rm, mkdir, readFile, writeFile, appendFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NodeIdentityStore, inspectPeerCertificate, type NodeIdentity, type PeerCertificate } from "../node-identity";
import { markerForState } from "../enrollment-marker";
import { parseClusterState } from "../state";
import { type OperationalStatusContext } from "../operational-status";
import type { CheckpointScope } from "../replica-manifest";
import { createRecipientKeyOffer, createSecretSealer, createSecretOpener, durableRecipientOffer, durableRecipientOpener, type SecretEnvelope } from "../secret-envelope";
import { sealPortableUser, openPortableUser, exportPortableUsers, restorePortableUsers, stagingDatabaseName, type PortableUser } from "../user-data-adapter";

import { exportPortableTable, restorePortableTable, type PortableTableRow, type TableSnapshot, type PhotoCompatibilityCheck, type StackCompatibilityCheck, type PortableTable } from "../portable-table-adapter";
import { encodeVersion } from "@/lib/server/modules/files/file-history-policy";
import { provisionStageDatabase, reopenStageDatabase } from "../stage-database";
import { inspectHaDatabase } from "../database-inventory";
import { captureDatabaseBundle, restoreDatabaseBundle } from "../database-bundle";
import { exportIntegrationSettings, restoreIntegrationSettings } from "../integration-settings-adapter";
import { exportIngressSettings, restoreIngressSettings } from "../ingress-settings-adapter";
import { encryptSecret as encryptFileSecret, decryptSecret as decryptFileSecret } from "@/lib/server/modules/files/secrets";

const { env } = vi.hoisted(() => ({ env: { AUTH_SESSION_SECRET: "synthetic-source-session-key-for-test", AUTH_TOTP_ENCRYPTION_KEY: undefined } }));
vi.mock("@/lib/server/env", () => ({ serverEnv: env }));
import { encryptSecret, decryptSecret } from "@/lib/server/modules/auth/totp-crypto";

const SOURCE_KEY = "synthetic-source-session-key-for-test";
const TARGET_KEY = "synthetic-target-session-key-for-test";
const secret = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
const codes = JSON.stringify(["synthetic-hashed-backup-code"]);
const stamp = "2026-01-01T00:00:00.000Z";
let root: string, a: NodeIdentity, b: NodeIdentity;
let primaryTrust: PeerCertificate[], standbyTrust: PeerCertificate[];
let source: OperationalStatusContext, target: OperationalStatusContext, scope: CheckpointScope;
const signal = () => new AbortController().signal;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "homeio-ha-users-"));
  a = await new NodeIdentityStore(join(root, "a")).initialize(randomUUID());
  b = await new NodeIdentityStore(join(root, "b")).initialize(randomUUID());
});
afterAll(async () => { await rm(root, { recursive: true, force: true }); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
beforeEach(() => {
  env.AUTH_SESSION_SECRET = SOURCE_KEY;
  const membership = { clusterId: randomUUID(), generation: 2, primaryNodeId: a.nodeId, members: [a.nodeId, b.nodeId] };
  const primary = parseClusterState({ version: 1, nodeId: a.nodeId, revision: 1, role: "primary", membership, operation: null });
  const standby = parseClusterState({ ...primary, nodeId: b.nodeId, role: "standby" });
  primaryTrust = [inspectPeerCertificate(b.certificate, b.nodeId)];
  standbyTrust = [inspectPeerCertificate(a.certificate, a.nodeId)];
  source = { local: a, pairing: { activeTrust: async () => primaryTrust }, loadState: async () => primary, loadMarker: async () => markerForState(primary) };
  target = { local: b, pairing: { activeTrust: async () => standbyTrust }, loadState: async () => standby, loadMarker: async () => markerForState(standby) };
  scope = { version: 1, clusterId: membership.clusterId, generation: 2, sourceNodeId: a.nodeId, targetNodeId: b.nodeId,
    checkpointId: randomUUID(), previousCheckpointDigest: null, planDigest: "a".repeat(64) };
});

function user() {
  return { id: "synthetic-user", username: "test-only", password_hash: "synthetic-password-hash", created_at: stamp,
    totp_secret: encryptSecret(secret), totp_enabled: true, totp_backup_codes: encryptSecret(codes),
    totp_enrolled_at: stamp, tour_seen_at: null, password_changed_at: stamp };
}

describe("HA portable encrypted accounts", () => {
  it("rewraps authenticator and recovery data under the destination's local key", async () => {
    const session = await createRecipientKeyOffer(target, scope);
    const sealer = await createSecretSealer(source, session.offer, scope);
    const opener = await createSecretOpener(target, session, sealer.header);
    try {
      const original = user();
      const wrapped = sealPortableUser(original, sealer);
      expect(JSON.stringify(wrapped)).not.toContain(secret);
      expect(JSON.stringify(wrapped)).not.toContain(original.password_hash);
      expect(JSON.stringify(wrapped)).not.toContain(codes);
      env.AUTH_SESSION_SECRET = TARGET_KEY;
      const imported = openPortableUser(wrapped, opener);
      expect(imported.totp_enabled).toBe(true);
      expect(imported.password_hash).toBe(original.password_hash);
      expect(decryptSecret(imported.totp_secret!)).toBe(secret);
      expect(decryptSecret(imported.totp_backup_codes!)).toBe(codes);
      expect(() => decryptSecret(original.totp_secret)).toThrow();
      expect(() => openPortableUser({ ...wrapped, id: "different-user" }, opener)).toThrow("HA state: conflict");
      expect(() => openPortableUser({ ...wrapped, envelope: { ...wrapped.envelope, tag: "A".repeat(22) } }, opener)).toThrow("HA state: conflict");
    } finally { sealer.destroy(); opener.destroy(); }
    expect(() => sealer.seal("test", "closed")).toThrow();
  });

  it("rejects altered, wrong-scope, expired and revoked recipient offers", async () => {
    const session = await createRecipientKeyOffer(target, scope);
    await expect(createSecretSealer(source, { ...session.offer, signature: "A".repeat(86) }, scope)).rejects.toMatchObject({ code: "conflict" });
    await expect(createSecretSealer(source, session.offer, { ...scope, checkpointId: randomUUID() })).rejects.toMatchObject({ code: "conflict" });
    vi.spyOn(Date, "now").mockReturnValue(session.offer.expiresAt + 1);
    await expect(createSecretSealer(source, session.offer, scope)).rejects.toMatchObject({ code: "conflict" });
    vi.restoreAllMocks();
    primaryTrust = [];
    await expect(createSecretSealer(source, session.offer, scope)).rejects.toMatchObject({ code: "conflict" });
  });

  it("retains an identity-wrapped recipient key across restart and refuses corrupt or missing keys", async () => {
    const keyRoot = join(root, "recipient-keys");
    await mkdir(keyRoot, { mode: 0o700 });
    const offer = await durableRecipientOffer(target, keyRoot, scope);
    expect(await durableRecipientOffer(target, keyRoot, scope)).toEqual(offer);
    const sealer = await createSecretSealer(source, offer, scope);
    try {
      const envelope = sealer.seal("restart-test", "synthetic-checkpoint-secret");
      const opener = await durableRecipientOpener(target, keyRoot, scope, sealer.header);
      try { expect(opener.open("restart-test", envelope)).toBe("synthetic-checkpoint-secret"); } finally { opener.destroy(); }
      const keyPath = join(keyRoot, scope.checkpointId, "recipient-key.json");
      const record = JSON.parse(await readFile(keyPath, "utf8"));
      expect(Object.keys(record).sort()).toEqual(["nonce", "offer", "tag", "version", "wrapped"]);
      // Tampering must not create a replacement key or silently accept it.
      await writeFile(keyPath, JSON.stringify({ ...record, tag: "A".repeat(22) }));
      await expect(durableRecipientOpener(target, keyRoot, scope, sealer.header)).rejects.toMatchObject({ code: "conflict" });
      await expect(durableRecipientOffer(target, keyRoot, scope)).rejects.toMatchObject({ code: "conflict" });
      await rm(keyPath);
      await expect(durableRecipientOpener(target, keyRoot, scope, sealer.header)).rejects.toMatchObject({ code: "conflict" });
      await expect(durableRecipientOffer(target, keyRoot, scope)).rejects.toMatchObject({ code: "conflict" });
    } finally { sealer.destroy(); }
  });

  it("strips pending TOTP instead of blocking, fails closed on unreadable enabled TOTP", async () => {
    const session = await createRecipientKeyOffer(target, scope);
    const sealer = await createSecretSealer(source, session.offer, scope);
    const opener = await createSecretOpener(target, session, sealer.header);
    try {
      const row = user();
      const pending = openPortableUser(sealPortableUser({ ...row, totp_enabled: false }, sealer), opener);
      expect(pending.totp_enabled).toBe(false);
      expect(pending.totp_secret).toBeNull();
      expect(pending.totp_backup_codes).toBeNull();
      expect(() => sealPortableUser({ ...row, totp_secret: null }, sealer)).toThrow("HA state: conflict");
      env.AUTH_SESSION_SECRET = TARGET_KEY;
      expect(() => sealPortableUser(row, sealer)).toThrow("HA state: conflict");
    } finally { sealer.destroy(); opener.destroy(); }
  });
});

const testUrl = process.env.HOMEIO_HA_PG_TEST_URL;
describe.skipIf(!testUrl)("HA actual PostgreSQL portable account transfer", () => {
  it("exports users and ingress from one consistent DB, restores only to marked staging with destination keys, sessions without device columns", async () => {
    const url = new URL(testUrl!);
    if (url.protocol !== "postgresql:" || url.hostname !== "127.0.0.1" || url.username !== "ha_test" ||
        !url.port || url.port === "5432" || url.pathname !== "/postgres" || !url.password || url.search || url.hash) {
      throw new Error("Use a dedicated loopback PostgreSQL test role on a nondefault port.");
    }
    const admin = new Pool({ connectionString: url.toString(), max: 1 });
    const sourceDb = "ha_test_" + randomUUID().replaceAll("-", "");
    const targetDb = stagingDatabaseName(scope.checkpointId);
    const localTargetDb = "ha_local_" + randomUUID().replaceAll("-", "");
    const pools: Pool[] = [];
    const created: string[] = [];
    const session = await createRecipientKeyOffer(target, scope);
    const sealer = await createSecretSealer(source, session.offer, scope);
    const opener = await createSecretOpener(target, session, sealer.header);
    try {
      for (const name of [sourceDb, localTargetDb]) {
        await admin.query(`CREATE DATABASE "${name}"`);
        created.push(name);
        const local = new URL(url); local.pathname = "/" + name;
        const pool = new Pool({ connectionString: local.toString(), max: 1 }); pools.push(pool);
        await migrate(drizzle(pool), { migrationsFolder: "drizzle" });
      }
      const [from, localTarget] = pools;
      await localTarget.query("INSERT INTO public.settings(id) VALUES ('singleton') ON CONFLICT DO NOTHING");
      await localTarget.query("UPDATE public.settings SET tailscale_tailnet='standby-local.invalid',telemetry_instance_id='target-local',default_storage_root='/standby' WHERE id='singleton'");
      const stageRoot = join(root, "staged-databases");
      await mkdir(stageRoot, { mode: 0o700 });
      const localUrl = new URL(url);
      localUrl.pathname = "/" + localTargetDb;
      const stageOptions = { localConnectionString: localUrl.toString(), privateRoot: stageRoot, scope,
        catalogDigest: (await inspectHaDatabase(from)).digest, signal: signal() };
      const provisioned = await provisionStageDatabase(stageOptions);
      created.push(targetDb);
      pools.push(provisioned.pool);
      expect(provisioned.database).toBe(targetDb);
      await expect(provisionStageDatabase(stageOptions)).rejects.toMatchObject({ code: "conflict" });
      const reopened = await reopenStageDatabase(stageOptions);
      await reopened.pool.end();
      expect(reopened.nonce).toBe(provisioned.nonce);
      const to = provisioned.pool;
      expect((await to.query("SELECT tailscale_tailnet,default_storage_root FROM public.settings WHERE id='singleton'")).rows[0]).toEqual({ tailscale_tailnet: "standby-local.invalid", default_storage_root: "/standby" });
      const original = user();
      const sourceFileKey = randomBytes(32).toString("base64");
      const targetFileKey = randomBytes(32).toString("base64");
      vi.stubEnv("FILES_CREDENTIALS_KEY", sourceFileKey);
      const tunnel = encryptFileSecret("synthetic-tunnel-token");
      const api = encryptFileSecret("synthetic-api-token");
      const access = encryptFileSecret("synthetic-drive-access");
      const refresh = encryptFileSecret("synthetic-drive-refresh");
      const shareToken = randomBytes(16).toString("base64url");
      await from.query(`INSERT INTO public.settings (id) VALUES ('singleton') ON CONFLICT DO NOTHING`);
      await from.query(`UPDATE public.settings SET appearance_json='{"theme":"dark"}', quiet_hours_json='{"enabled":true}',
        do_not_disturb=true, cloudflare_tunnel_enabled=true, cloudflare_tunnel_domain='example.invalid',
        cloudflare_tunnel_token_ciphertext=$1, cloudflare_tunnel_token_iv=$2, cloudflare_tunnel_token_tag=$3,
        cloudflare_api_token_ciphertext=$4, cloudflare_api_token_iv=$5, cloudflare_api_token_tag=$6,
        tailscale_tailnet='source-local.invalid' WHERE id='singleton'`,
        [tunnel.ciphertext, tunnel.iv, tunnel.tag, api.ciphertext, api.iv, api.tag]);
      const google = encryptFileSecret("synthetic-google-client-secret");
      const smtp = JSON.stringify(encryptFileSecret("synthetic-smtp-password"));
      const hooks = JSON.stringify(encryptFileSecret('[{"url":"https://example.invalid/synthetic-secret-hook"}]'));
      const offsite = JSON.stringify(encryptFileSecret("synthetic-offsite-password"));
      const relay = JSON.stringify(encryptFileSecret("synthetic-relay-token"));
      await from.query(`UPDATE public.settings SET google_client_id='synthetic-client',google_redirect_uri='https://example.invalid/callback',
        google_client_secret_ciphertext=$1,google_client_secret_iv=$2,google_client_secret_tag=$3,timezone='America/Toronto',
        smtp_json='{"host":"smtp.example.invalid"}',smtp_password_secret=$4,webhooks_secret=$5,
        offsite_json='{"enabled":true,"shareId":"network","encrypt":true}',offsite_password_secret=$6,
        remote_access_json='{"name":"test-relay","apps":["custom"]}',remote_access_token_secret=$7,
        photos_ml_enabled=true,apps_auto_update=true,mcp_enabled=true,domains_json='[{"domain":"example.invalid"}]' WHERE id='singleton'`,
        [google.ciphertext, google.iv, google.tag, smtp, hooks, offsite, relay]);
      await to.query("INSERT INTO public.settings (id) VALUES ('singleton') ON CONFLICT DO NOTHING");
      await to.query("UPDATE public.settings SET tailscale_tailnet='standby-local.invalid', telemetry_instance_id='target-local', default_storage_root='/standby', cloudflare_tunnel_enabled=true WHERE id='singleton'");
      await from.query("INSERT INTO public.users (id, username, password_hash, created_at, totp_secret, totp_enabled, totp_backup_codes, totp_enrolled_at, password_changed_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
        [original.id, original.username, original.password_hash, stamp, original.totp_secret, true, original.totp_backup_codes, stamp, stamp]);
      // Cross the bounded 64-row page boundary to exercise keyset pagination.
      await from.query("INSERT INTO public.users(id,username,password_hash) SELECT 'bulk-' || lpad(i::text,3,'0'), 'bulk-' || i::text, 'synthetic-hash' FROM generate_series(1,65) i");
      await from.query("INSERT INTO public.sessions (id, user_id, expires_at, user_agent, ip, locked_at) VALUES ('11111111-1111-4111-8111-111111111111',$1,now() + interval '1 day','Synthetic UA','192.0.2.1',now())", [original.id]);
      await from.query("INSERT INTO public.sessions (id, user_id, expires_at, created_at) VALUES ('22222222-2222-4222-8222-222222222222',$1,now() - interval '1 hour',now() - interval '2 hours')", [original.id]);
      await from.query("INSERT INTO public.desktop_links(id,name,url) VALUES ('link','Example','https://example.invalid')");
      await from.query("INSERT INTO public.file_history_preferences(user_id,settings) VALUES ($1, '{\"counter\":9007199254740993}')", [original.id]);
      await from.query("INSERT INTO public.photos(id,path,size_bytes,mtime,taken_at) VALUES ('photo','Pictures/test.jpg',123,now(),now())");
      await from.query("INSERT INTO public.photo_albums(id,name,cover_photo_id) VALUES ('album','Test Album','photo')");
      await from.query("INSERT INTO public.photo_people(id,name,hidden) VALUES ('person','Test Person',true)");
      await from.query("INSERT INTO public.photo_album_items(album_id,photo_id) VALUES ('album','photo')");
      await from.query("INSERT INTO public.custom_store_apps(app_id,name,source_type,source_text,compose_content) VALUES ('custom','Test','manual','synthetic','services: {}')");
      await from.query("INSERT INTO public.container_customizations(container_name,display_name) VALUES ('container','Test Container')");
      await from.query("INSERT INTO public.notifications(id,title,body) VALUES ('notice','Test','Synthetic history')");
      await from.query("INSERT INTO public.mcp_keys(id,name,key_hash,key_hint,scope,last_used_at) VALUES ('mcp','Test','synthetic-hash','hint','read',now())");
      await from.query("INSERT INTO public.scheduled_tasks(id,label,task_type,cron_expression,enabled,last_run_status,next_run_at) VALUES ('task','Test','command','0 3 * * *',true,'success',now())");
      await from.query("INSERT INTO public.app_health(app_id,restart_policy,state,restart_count,window_started_at) VALUES ('custom','always','healthy',3,now())");
      await from.query("INSERT INTO public.files_google_drive_tokens(id,email,access_token_ciphertext,access_token_iv,access_token_tag,refresh_token_ciphertext,refresh_token_iv,refresh_token_tag) VALUES ('drive','synthetic@example.invalid',$1,$2,$3,$4,$5,$6)",
        [access.ciphertext, access.iv, access.tag, refresh.ciphertext, refresh.iv, refresh.tag]);
      await from.query("INSERT INTO public.files_google_drive_tokens(id,email,access_token_ciphertext,access_token_iv,access_token_tag) VALUES ('drive-no-refresh','second@example.invalid',$1,$2,$3)",
        [access.ciphertext, access.iv, access.tag]);
      await from.query("INSERT INTO public.file_share_links(token,path) VALUES ($1,'Documents/file.txt')", [shareToken]);
      await from.query("INSERT INTO public.files_favorites(user_id,paths) VALUES ($1,'[\"Documents\",\"Pictures\"]')", [original.id]);
      await from.query("INSERT INTO public.files_trash_entries(id,trash_path,original_path) VALUES ('trash','Trash/file.txt','Documents/file.txt')");
      await from.query("INSERT INTO public.files_local_shares(id,share_name,source_path,shared_path) VALUES ('local','Documents','Documents','Shared/Documents')");
      await from.query("INSERT INTO public.files_network_shares(id,host,share,username,mount_path,password_ciphertext,password_iv,password_tag) VALUES ('network','example.invalid','Media','synthetic','Network/example.invalid/Media',$1,$2,$3)", [access.ciphertext, access.iv, access.tag]);
      // Base64 synthetic random data is valid UTF-8 but incompressible enough to cross multiple envelope boundaries.
      const version = encodeVersion(Buffer.from(randomBytes(96 * 1024).toString("base64")), "Documents/version.txt");
      await from.query("INSERT INTO public.file_versions(id,user_id,path,size_bytes,stored_bytes,digest,payload) VALUES ('version',$1,'Documents/version.txt',$2,$3,$4,$5)", [original.id, version.sizeBytes, version.storedBytes, version.digest, version.payload]);
      await from.query("INSERT INTO public.photo_embeddings(photo_id,clip) VALUES ('photo',ARRAY[0.1,0.2,0.3]::real[])");
      await from.query("INSERT INTO public.photo_faces(id,photo_id,person_id,x1,y1,x2,y2,score,embedding) VALUES ('face','photo','person',0.1,0.2,0.4,0.5,0.9,ARRAY[0.1,0.2]::real[])");
      const compatibility = vi.fn<PhotoCompatibilityCheck>(async request => {
        // Explicit test fixture validates the adapter callback contract, not a real photo model or target filesystem.
        if (request.kind === "photo") expect(request).toEqual({ kind: "photo", id: "photo", path: "Pictures/test.jpg", thumbnail: false, missing: false });
        else expect(request.dimensions).toBe(request.vector === "clip" ? 3 : 2);
      });
      await from.query("INSERT INTO public.app_stacks(app_id,template_name,stack_name,compose_path,status,web_ui_port,app_data_root,env_json) VALUES ('custom','custom','test','/DATA/stacks/custom/docker-compose.yml','installed',8080,'/DATA/AppData','{\"SYNTHETIC_ENV\":\"synthetic-stack-secret\"}')");
      const stackCompatibility = vi.fn<StackCompatibilityCheck>(async stack => {
        expect(stack).toMatchObject({ appId: "custom", composePath: "/DATA/stacks/custom/docker-compose.yml", appDataRoot: "/DATA/AppData", webUiPort: 8080 });
      });
      const tables: PortableTable[] = ["sessions", "desktop_links", "file_history_preferences", "photos", "photo_albums", "photo_people", "photo_album_items", "photo_embeddings", "photo_faces",
        "custom_store_apps", "container_customizations", "notifications", "mcp_keys", "scheduled_tasks", "app_health", "files_google_drive_tokens", "file_share_links", "files_favorites", "files_trash_entries", "files_local_shares", "files_network_shares", "file_versions", "app_stacks"];
      const shared = new Map<PortableTable, { records: PortableTableRow[]; snapshot: TableSnapshot }>();
      const records: PortableUser[] = [];
      const read = await from.connect();
      let snapshot;
      let ingress!: SecretEnvelope;
      let integrations!: Record<string, SecretEnvelope>;
      try {
        await read.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        snapshot = await exportPortableUsers(read, sealer, signal(), async record => { records.push(record); });
        ingress = await exportIngressSettings(read, sealer, signal());
        integrations = await exportIntegrationSettings(read, sealer, signal());
        for (const table of tables) {
          const records: PortableTableRow[] = [];
          const snapshot = await exportPortableTable({ client: read, table, sealer, signal: signal(), emit: async record => { records.push(record); } });
          shared.set(table, { records, snapshot });
        }
        await read.query("COMMIT");
      } finally { read.release(); }
      expect(shared.get("file_versions")!.records[0].envelopes.length).toBeGreaterThan(1);
      expect(JSON.stringify(shared.get("files_google_drive_tokens"))).not.toContain("synthetic-drive-access");
      expect(JSON.stringify(shared.get("files_google_drive_tokens"))).not.toContain(access.ciphertext);
      expect(JSON.stringify(shared.get("file_share_links"))).not.toContain(shareToken);
      const spool = join(root, "database-spool");
      await mkdir(spool, { mode: 0o700 });
      const bundle = await captureDatabaseBundle({ pool: from, directory: spool, scope, sealer, maxBytes: 16 * 1024 * 1024, signal: signal() });
      expect(JSON.stringify(bundle.header)).toBe(JSON.stringify(sealer.header));
      expect((await readFile(join(spool, "bundle.json"), "utf8"))).not.toContain("synthetic-smtp-password");
      const rejectedSpool = join(root, "database-spool-budget");
      await mkdir(rejectedSpool, { mode: 0o700 });
      await expect(captureDatabaseBundle({ pool: from, directory: rejectedSpool, scope, sealer, maxBytes: 1, signal: signal() })).rejects.toMatchObject({ code: "conflict" });
      await expect(readFile(join(rejectedSpool, "bundle.json"))).rejects.toMatchObject({ code: "ENOENT" });
      expect(JSON.stringify(integrations)).not.toContain("synthetic-smtp-password");
      expect(JSON.stringify(integrations)).not.toContain("synthetic-secret-hook");
      expect(JSON.stringify(integrations)).not.toContain("synthetic-relay-token");
      expect(JSON.stringify(shared.get("app_stacks"))).not.toContain("synthetic-stack-secret");
      expect(JSON.stringify(ingress)).not.toContain("synthetic-tunnel-token");
      expect(JSON.stringify(ingress)).not.toContain("source-local.invalid");
      const badSource = await from.connect();
      try {
        // A partially encrypted credential group must never be silently cleared.
        await badSource.query("UPDATE public.settings SET cloudflare_tunnel_token_tag=NULL WHERE id='singleton'");
        await badSource.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        await expect(exportIngressSettings(badSource, sealer, signal())).rejects.toMatchObject({ code: "conflict" });
        await badSource.query("ROLLBACK");
        await badSource.query("UPDATE public.settings SET cloudflare_tunnel_token_tag=$1 WHERE id='singleton'", [tunnel.tag]);
        await badSource.query("UPDATE public.files_google_drive_tokens SET refresh_token_tag=NULL WHERE id='drive'");
        await badSource.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        await expect(exportPortableTable({ client: badSource, table: "files_google_drive_tokens", sealer, signal: signal(), emit: async () => {} })).rejects.toMatchObject({ code: "conflict" });
        await badSource.query("ROLLBACK");
        await badSource.query("UPDATE public.files_google_drive_tokens SET refresh_token_tag=$1 WHERE id='drive'", [refresh.tag]);
        await badSource.query("UPDATE public.file_share_links SET path='../escape'");
        await badSource.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        await expect(exportPortableTable({ client: badSource, table: "file_share_links", sealer, signal: signal(), emit: async () => {} })).rejects.toMatchObject({ code: "conflict" });
        await badSource.query("ROLLBACK");
        await badSource.query("UPDATE public.file_share_links SET path='Documents/file.txt'");
        vi.stubEnv("FILES_CREDENTIALS_KEY", targetFileKey);
        await badSource.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        await expect(exportIngressSettings(badSource, sealer, signal())).rejects.toMatchObject({ code: "conflict" });
        await badSource.query("ROLLBACK");
      } finally { badSource.release(); }
      expect(snapshot.rows).toBe(66);
      expect(JSON.stringify(records)).not.toContain(secret);
      const nonce = provisioned.nonce;
      const write = await to.connect();
      env.AUTH_SESSION_SECRET = TARGET_KEY;
      vi.stubEnv("FILES_CREDENTIALS_KEY", targetFileKey);
      const input = async function* () { yield* records; };
      try {
        await write.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
        await expect(restorePortableUsers({ client: write, checkpointId: scope.checkpointId, localNonce: "0".repeat(64), opener,
          records: input(), expected: snapshot, signal: signal() })).rejects.toMatchObject({ code: "conflict" });
        await write.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
        await expect(restorePortableUsers({ client: write, checkpointId: scope.checkpointId, localNonce: nonce, opener,
          records: input(), expected: { ...snapshot, digest: "0".repeat(64) }, signal: signal() })).rejects.toMatchObject({ code: "conflict" });
        expect((await write.query("SELECT count(*)::int AS count FROM public.users")).rows[0].count).toBe(0);
        await write.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
        await expect(restorePortableUsers({ client: write, checkpointId: scope.checkpointId, localNonce: nonce, opener,
          records: input(), expected: snapshot, signal: signal() })).resolves.toEqual(snapshot);
        // The account and ingress adapters share this same isolated transaction.
        await expect(restoreIngressSettings({ client: write, checkpointId: scope.checkpointId, localNonce: nonce,
          opener, envelope: { ...ingress, tag: "A".repeat(22) }, signal: signal() })).rejects.toMatchObject({ code: "conflict" });
        expect((await write.query("SELECT count(*)::int AS count FROM public.users")).rows[0].count).toBe(0);
        expect((await write.query("SELECT cloudflare_tunnel_enabled AS enabled FROM public.settings WHERE id='singleton'")).rows[0].enabled).toBe(true);
        await write.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
        await restorePortableUsers({ client: write, checkpointId: scope.checkpointId, localNonce: nonce, opener,
          records: input(), expected: snapshot, signal: signal() });
        await expect(restoreIngressSettings({ client: write, checkpointId: scope.checkpointId, localNonce: nonce,
          opener, envelope: ingress, signal: signal() })).resolves.toEqual({ tunnelDesiredEnabled: true, domain: "example.invalid" });
        const share = shared.get("file_share_links")!;
        await expect(restorePortableTable({ client: write, table: "file_share_links", checkpointId: scope.checkpointId, localNonce: nonce,
          opener, records: (async function* () { yield { ...share.records[0], keyDigest: "0".repeat(64) }; })(), expected: share.snapshot, signal: signal() })).rejects.toMatchObject({ code: "conflict" });
        expect((await write.query("SELECT count(*)::int AS count FROM public.users")).rows[0].count).toBe(0);
        await write.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
        await restorePortableUsers({ client: write, checkpointId: scope.checkpointId, localNonce: nonce, opener,
          records: input(), expected: snapshot, signal: signal() });
        await restoreIngressSettings({ client: write, checkpointId: scope.checkpointId, localNonce: nonce, opener, envelope: ingress, signal: signal() });
        await expect(restoreIntegrationSettings({ client: write, checkpointId: scope.checkpointId, localNonce: nonce,
          opener, envelopes: { ...integrations, smtp_password_secret: { ...integrations.smtp_password_secret, tag: "A".repeat(22) } }, signal: signal() })).rejects.toMatchObject({ code: "conflict" });
        expect((await write.query("SELECT count(*)::int AS count FROM public.users")).rows[0].count).toBe(0);
        await write.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
        await restorePortableUsers({ client: write, checkpointId: scope.checkpointId, localNonce: nonce, opener,
          records: input(), expected: snapshot, signal: signal() });
        await restoreIngressSettings({ client: write, checkpointId: scope.checkpointId, localNonce: nonce, opener, envelope: ingress, signal: signal() });
        const photo = shared.get("photos")!;
        await expect(restorePortableTable({ client: write, table: "photos", checkpointId: scope.checkpointId, localNonce: nonce,
          opener, records: (async function* () { yield* photo.records; })(), expected: photo.snapshot, signal: signal() })).rejects.toMatchObject({ code: "conflict" });
        expect((await write.query("SELECT count(*)::int AS count FROM public.users")).rows[0].count).toBe(0);
        await write.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
        await restorePortableUsers({ client: write, checkpointId: scope.checkpointId, localNonce: nonce, opener,
          records: input(), expected: snapshot, signal: signal() });
        await restoreIngressSettings({ client: write, checkpointId: scope.checkpointId, localNonce: nonce, opener, envelope: ingress, signal: signal() });
        for (const table of tables) {
          const dataset = shared.get(table)!;
          const stream = async function* () { yield* dataset.records; };
          await expect(restorePortableTable({ client: write, table, checkpointId: scope.checkpointId, localNonce: nonce,
            opener, records: stream(), expected: dataset.snapshot, signal: signal(), verifyPhotoCompatibility: compatibility, verifyStackCompatibility: stackCompatibility })).resolves.toEqual(dataset.snapshot);
        }
        await expect(restoreIntegrationSettings({ client: write, checkpointId: scope.checkpointId, localNonce: nonce,
          opener, envelopes: integrations, signal: signal() })).resolves.toEqual({ photoModelDesired: true, autoUpdateDesired: true, mcpDesired: true,
          offsiteDesired: true, remoteAccessDesired: true });
        await write.query("COMMIT");
      } finally { write.release(); }
      const actual = (await to.query("SELECT to_jsonb(u) AS row FROM public.users u WHERE id='synthetic-user'")).rows[0].row;
      expect(actual.password_hash).toBe(original.password_hash);
      expect(decryptSecret(actual.totp_secret)).toBe(secret);
      expect(decryptSecret(actual.totp_backup_codes)).toBe(codes);
      const restoredSessions = (await to.query(
        "SELECT id, user_id, user_agent, ip, locked_at FROM public.sessions")).rows;
      expect(restoredSessions).toHaveLength(1);
      expect(restoredSessions[0]).toMatchObject({
        id: "11111111-1111-4111-8111-111111111111",
        user_id: original.id, user_agent: null, ip: null,
      });
      expect(restoredSessions[0].locked_at).not.toBeNull();
      expect((await to.query("SELECT count(*)::int AS count FROM public.users")).rows[0].count).toBe(66);
      const settings = (await to.query("SELECT * FROM public.settings WHERE id='singleton'")).rows[0];
      expect(settings).toMatchObject({ appearance_json: { theme: "dark" }, do_not_disturb: true,
        quiet_hours_json: { enabled: true }, cloudflare_tunnel_enabled: false, cloudflare_tunnel_domain: "example.invalid",
        tailscale_tailnet: "standby-local.invalid", telemetry_instance_id: "target-local", default_storage_root: "/standby" });
      expect(decryptFileSecret({ ciphertext: settings.cloudflare_tunnel_token_ciphertext,
        iv: settings.cloudflare_tunnel_token_iv, tag: settings.cloudflare_tunnel_token_tag })).toBe("synthetic-tunnel-token");
      expect(decryptFileSecret({ ciphertext: settings.cloudflare_api_token_ciphertext,
        iv: settings.cloudflare_api_token_iv, tag: settings.cloudflare_api_token_tag })).toBe("synthetic-api-token");
      expect(() => decryptFileSecret(tunnel)).toThrow();
      expect((await to.query("SELECT url FROM public.desktop_links")).rows[0].url).toBe("https://example.invalid");
      expect((await to.query("SELECT settings->>'counter' AS counter FROM public.file_history_preferences")).rows[0].counter).toBe("9007199254740993");
      expect((await to.query("SELECT cover_photo_id FROM public.photo_albums")).rows[0].cover_photo_id).toBe("photo");
      expect((await to.query("SELECT hidden FROM public.photo_people")).rows[0].hidden).toBe(true);
      expect((await to.query("SELECT album_id,photo_id FROM public.photo_album_items")).rows[0]).toEqual({ album_id: "album", photo_id: "photo" });
      expect((await to.query("SELECT compose_content FROM public.custom_store_apps")).rows[0].compose_content).toBe("services: {}");
      expect((await to.query("SELECT display_name FROM public.container_customizations")).rows[0].display_name).toBe("Test Container");
      expect((await to.query("SELECT body FROM public.notifications")).rows[0].body).toBe("Synthetic history");
      expect((await to.query("SELECT key_hash,last_used_at FROM public.mcp_keys")).rows[0]).toEqual({ key_hash: "synthetic-hash", last_used_at: null });
      const task = (await to.query("SELECT enabled,last_run_status,next_run_at FROM public.scheduled_tasks")).rows[0];
      expect(task.enabled).toBe(true);
      expect(task.last_run_status).toBe("success");
      expect(task.next_run_at).not.toBeNull();
      expect((await to.query("SELECT restart_policy,state,restart_count FROM public.app_health")).rows[0]).toEqual({ restart_policy: "always", state: "unknown", restart_count: 0 });
      const drive = (await to.query("SELECT * FROM public.files_google_drive_tokens WHERE id='drive'")).rows[0];
      expect(decryptFileSecret({ ciphertext: drive.access_token_ciphertext, iv: drive.access_token_iv, tag: drive.access_token_tag })).toBe("synthetic-drive-access");
      expect(decryptFileSecret({ ciphertext: drive.refresh_token_ciphertext, iv: drive.refresh_token_iv, tag: drive.refresh_token_tag })).toBe("synthetic-drive-refresh");
      expect(drive.access_token_ciphertext).not.toBe(access.ciphertext);
      expect((await to.query("SELECT refresh_token_ciphertext FROM public.files_google_drive_tokens WHERE id='drive-no-refresh'")).rows[0].refresh_token_ciphertext).toBeNull();
      expect((await to.query("SELECT token,path FROM public.file_share_links")).rows[0]).toEqual({ token: shareToken, path: "Documents/file.txt" });
      expect((await to.query("SELECT paths FROM public.files_favorites")).rows[0].paths).toEqual(["Documents", "Pictures"]);
      expect((await to.query("SELECT trash_path,original_path FROM public.files_trash_entries")).rows[0]).toEqual({ trash_path: "Trash/file.txt", original_path: "Documents/file.txt" });
      expect((await to.query("SELECT shared_path FROM public.files_local_shares")).rows[0].shared_path).toBe("Shared/Documents");
      const network = (await to.query("SELECT * FROM public.files_network_shares")).rows[0];
      expect(network.mount_path).toBe("Network/example.invalid/Media");
      expect(decryptFileSecret({ ciphertext: network.password_ciphertext, iv: network.password_iv, tag: network.password_tag })).toBe("synthetic-drive-access");
      expect((await to.query("SELECT size_bytes,stored_bytes,digest,payload FROM public.file_versions")).rows[0]).toEqual({ size_bytes: version.sizeBytes, stored_bytes: version.storedBytes, digest: version.digest, payload: version.payload });
      expect((await to.query("SELECT path,size_bytes FROM public.photos")).rows[0]).toEqual({ path: "Pictures/test.jpg", size_bytes: "123" });
      expect((await to.query("SELECT clip FROM public.photo_embeddings")).rows[0].clip).toHaveLength(3);
      expect((await to.query("SELECT person_id,embedding FROM public.photo_faces")).rows[0]).toMatchObject({ person_id: "person" });
      expect(compatibility).toHaveBeenCalledTimes(3);
      expect(stackCompatibility).toHaveBeenCalledTimes(1);
      expect((await to.query("SELECT env_json, status FROM public.app_stacks")).rows[0]).toEqual({ env_json: { SYNTHETIC_ENV: "synthetic-stack-secret" }, status: "installed" });
      expect(settings).toMatchObject({ google_client_id: "synthetic-client", timezone: "America/Toronto", smtp_json: { host: "smtp.example.invalid" },
        webhooks_secret: null, offsite_json: {}, offsite_password_secret: null, remote_access_json: {}, remote_access_token_secret: null,
        photos_ml_enabled: true, apps_auto_update: true, mcp_enabled: true, domains_json: [{ domain: "example.invalid" }] });
      expect(settings.smtp_password_secret).not.toBeNull();
      expect(settings.webhooks_secret).not.toBeNull();
      expect(settings.push_devices_secret).not.toBeNull();
      expect(decryptFileSecret({ ciphertext: settings.google_client_secret_ciphertext, iv: settings.google_client_secret_iv, tag: settings.google_client_secret_tag })).toBe("synthetic-google-client-secret");

      // Disposable test stage only: clear the previously verified adapter fixture.
      await to.query("TRUNCATE public.users, public." + tables.join(", public.") + " CASCADE");
      const bundleOptions = { pool: to, directory: spool, scope, localNonce: nonce, expectedManifestDigest: bundle.manifestDigest,
        opener, maxBytes: 16 * 1024 * 1024, signal: signal(), verifyPhotoCompatibility: compatibility, verifyStackCompatibility: stackCompatibility };
      // Fail late, after earlier table inserts. The complete stage must roll back.
      const historyFile = join(spool, "file_versions.ndjson");
      const historyContents = await readFile(historyFile);
      await appendFile(historyFile, "{}\n");
      await expect(restoreDatabaseBundle(bundleOptions)).rejects.toMatchObject({ code: "conflict" });
      expect((await to.query("SELECT count(*)::int AS count FROM public.users")).rows[0].count).toBe(0);
      expect((await to.query("SELECT count(*)::int AS count FROM public.app_stacks")).rows[0].count).toBe(0);
      await writeFile(historyFile, historyContents);
      await expect(restoreDatabaseBundle({ ...bundleOptions, expectedManifestDigest: "0".repeat(64) })).rejects.toMatchObject({ code: "conflict" });
      await expect(restoreDatabaseBundle(bundleOptions)).resolves.toMatchObject({ manifestDigest: bundle.manifestDigest, catalogDigest: bundle.catalogDigest });
      expect((await to.query("SELECT count(*)::int AS count FROM public.users")).rows[0].count).toBe(66);
      expect((await to.query("SELECT token FROM public.file_share_links")).rows[0].token).toBe(shareToken);
      expect((await to.query("SELECT enabled FROM public.scheduled_tasks")).rows[0].enabled).toBe(true);
    } finally {
      sealer.destroy(); opener.destroy();
      await Promise.all(pools.map(pool => pool.end()));
      try { for (const name of created) await admin.query(`DROP DATABASE "${name}"`); }
      finally { await admin.end(); }
    }
  }, 60_000);
});
