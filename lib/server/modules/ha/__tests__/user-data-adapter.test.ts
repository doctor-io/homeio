import { randomUUID, randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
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
import { createRecipientKeyOffer, createSecretSealer, createSecretOpener, type SecretEnvelope } from "../secret-envelope";
import { sealPortableUser, openPortableUser, exportPortableUsers, restorePortableUsers, stagingDatabaseName, type PortableUser } from "../user-data-adapter";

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

  it("fails closed on partially enrolled or unreadable source TOTP data", async () => {
    const session = await createRecipientKeyOffer(target, scope);
    const sealer = await createSecretSealer(source, session.offer, scope);
    try {
      const row = user();
      expect(() => sealPortableUser({ ...row, totp_enabled: false }, sealer)).toThrow("HA state: conflict");
      expect(() => sealPortableUser({ ...row, totp_secret: null }, sealer)).toThrow("HA state: conflict");
      env.AUTH_SESSION_SECRET = TARGET_KEY;
      expect(() => sealPortableUser(row, sealer)).toThrow("HA state: conflict");
    } finally { sealer.destroy(); }
  });
});

const testUrl = process.env.HOMEIO_HA_PG_TEST_URL;
describe.skipIf(!testUrl)("HA actual PostgreSQL portable account transfer", () => {
  it("exports users and ingress from one consistent DB, restores only to marked staging with destination keys, without sessions", async () => {
    const url = new URL(testUrl!);
    if (url.protocol !== "postgresql:" || url.hostname !== "127.0.0.1" || url.username !== "ha_test" ||
        !url.port || url.port === "5432" || url.pathname !== "/postgres" || !url.password || url.search || url.hash) {
      throw new Error("Use a dedicated loopback PostgreSQL test role on a nondefault port.");
    }
    const admin = new Pool({ connectionString: url.toString(), max: 1 });
    const sourceDb = "ha_test_" + randomUUID().replaceAll("-", "");
    const targetDb = stagingDatabaseName(scope.checkpointId);
    const pools: Pool[] = [];
    const created: string[] = [];
    const session = await createRecipientKeyOffer(target, scope);
    const sealer = await createSecretSealer(source, session.offer, scope);
    const opener = await createSecretOpener(target, session, sealer.header);
    try {
      for (const name of [sourceDb, targetDb]) {
        await admin.query(`CREATE DATABASE "${name}"`);
        created.push(name);
        const local = new URL(url); local.pathname = "/" + name;
        const pool = new Pool({ connectionString: local.toString(), max: 1 }); pools.push(pool);
        await migrate(drizzle(pool), { migrationsFolder: "drizzle" });
      }
      const [from, to] = pools;
      const original = user();
      const sourceFileKey = randomBytes(32).toString("base64");
      const targetFileKey = randomBytes(32).toString("base64");
      vi.stubEnv("FILES_CREDENTIALS_KEY", sourceFileKey);
      const tunnel = encryptFileSecret("synthetic-tunnel-token");
      const api = encryptFileSecret("synthetic-api-token");
      await from.query(`INSERT INTO public.settings (id) VALUES ('singleton') ON CONFLICT DO NOTHING`);
      await from.query(`UPDATE public.settings SET appearance_json='{"theme":"dark"}', quiet_hours_json='{"enabled":true}',
        do_not_disturb=true, cloudflare_tunnel_enabled=true, cloudflare_tunnel_domain='example.invalid',
        cloudflare_tunnel_token_ciphertext=$1, cloudflare_tunnel_token_iv=$2, cloudflare_tunnel_token_tag=$3,
        cloudflare_api_token_ciphertext=$4, cloudflare_api_token_iv=$5, cloudflare_api_token_tag=$6,
        tailscale_tailnet='source-local.invalid' WHERE id='singleton'`,
        [tunnel.ciphertext, tunnel.iv, tunnel.tag, api.ciphertext, api.iv, api.tag]);
      await to.query("INSERT INTO public.settings (id) VALUES ('singleton') ON CONFLICT DO NOTHING");
      await to.query("UPDATE public.settings SET tailscale_tailnet='standby-local.invalid', telemetry_instance_id='target-local', default_storage_root='/standby', cloudflare_tunnel_enabled=true WHERE id='singleton'");
      await from.query("INSERT INTO public.users (id, username, password_hash, created_at, totp_secret, totp_enabled, totp_backup_codes, totp_enrolled_at, password_changed_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
        [original.id, original.username, original.password_hash, stamp, original.totp_secret, true, original.totp_backup_codes, stamp, stamp]);
      // Cross the bounded 64-row page boundary to exercise keyset pagination.
      await from.query("INSERT INTO public.users(id,username,password_hash) SELECT 'bulk-' || lpad(i::text,3,'0'), 'bulk-' || i::text, 'synthetic-hash' FROM generate_series(1,65) i");
      await from.query("INSERT INTO public.sessions (id, user_id, expires_at) VALUES ('synthetic-session',$1,now() + interval '1 day')", [original.id]);
      const records: PortableUser[] = [];
      const read = await from.connect();
      let snapshot;
      let ingress!: SecretEnvelope;
      try {
        await read.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        snapshot = await exportPortableUsers(read, sealer, signal(), async record => { records.push(record); });
        ingress = await exportIngressSettings(read, sealer, signal());
        await read.query("COMMIT");
      } finally { read.release(); }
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
        vi.stubEnv("FILES_CREDENTIALS_KEY", targetFileKey);
        await badSource.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        await expect(exportIngressSettings(badSource, sealer, signal())).rejects.toMatchObject({ code: "conflict" });
        await badSource.query("ROLLBACK");
      } finally { badSource.release(); }
      expect(snapshot.rows).toBe(66);
      expect(JSON.stringify(records)).not.toContain(secret);
      const nonce = randomBytes(32).toString("hex");
      await to.query("CREATE SCHEMA homeio_ha_stage");
      await to.query("CREATE TABLE homeio_ha_stage.marker (checkpoint_id text NOT NULL, nonce text NOT NULL)");
      await to.query("INSERT INTO homeio_ha_stage.marker VALUES ($1,$2)", [scope.checkpointId, nonce]);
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
        await write.query("COMMIT");
      } finally { write.release(); }
      const actual = (await to.query("SELECT to_jsonb(u) AS row FROM public.users u WHERE id='synthetic-user'")).rows[0].row;
      expect(actual.password_hash).toBe(original.password_hash);
      expect(decryptSecret(actual.totp_secret)).toBe(secret);
      expect(decryptSecret(actual.totp_backup_codes)).toBe(codes);
      expect((await to.query("SELECT 1 FROM public.sessions")).rows).toHaveLength(0);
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
    } finally {
      sealer.destroy(); opener.destroy();
      await Promise.all(pools.map(pool => pool.end()));
      try { for (const name of created) await admin.query(`DROP DATABASE "${name}"`); }
      finally { await admin.end(); }
    }
  }, 60_000);
});
