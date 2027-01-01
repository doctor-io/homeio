/**
 * Two-node HA e2e harness: one real Homeio HA node stack per process.
 * Commands arrive as JSON lines on stdin; each reply is one
 * `RESULT <json>` line on stdout. Environment (state dir, database,
 * listen host, secrets) is per-process, exactly like two installs.
 * Only used by two-node-e2e.integration.test.ts (opt-in).
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { encryptSecret } from "@/lib/server/modules/auth/totp-crypto";
import { serverEnv } from "@/lib/server/env";
import {
  acceptHaAdmission, acknowledgeHaAdmission, approveHaPeer, buildAndSaveHaConfig,
  buildHaEvidence, claimHaJoinCode, collectHaPreflight, createHaCluster,
  grantHaAutoSetupConsent, issueHaJoinCode, pendingHaPeer, provisionHaNode,
  registerHaOwnershipVerifier, runHaAutoSetup, runHaSwitchover, runHaSyncNow,
  startHaControlListenerService,
} from "../../service";
import { getHaStatus, refreshHaRuntime, startHaRuntime } from "../../runtime";

const filesRoot = process.env.HA_E2E_FILES_ROOT!;
const pool = new Pool({ connectionString: serverEnv.DATABASE_URL, max: 2 });
pool.on("error", () => undefined); // DB rename terminates idle backends

async function setup(label: string) {
  await migrate(drizzle(pool), { migrationsFolder: "drizzle" });
  await pool.query("INSERT INTO public.settings(id) VALUES ('singleton') ON CONFLICT DO NOTHING");
  await pool.query(
    "UPDATE public.settings SET tailscale_tailnet=$1, cloudflare_tunnel_enabled=false WHERE id='singleton'",
    [`${label}-local.invalid`]);
  await mkdir(join(filesRoot, "nested"), { recursive: true });
  if (label === "a") {
    await writeFile(join(filesRoot, "hello.txt"), "hello from A v1\n");
    await writeFile(join(filesRoot, "nested", "data.bin"), Buffer.alloc(300 * 1024, 7));
    await pool.query(
      `INSERT INTO public.users(id, username, password_hash, totp_secret, totp_enabled,
         totp_backup_codes, totp_enrolled_at)
       VALUES ('e2e-user','e2e-admin','synthetic-hash',$1,true,$2,now())
       ON CONFLICT (id) DO NOTHING`,
      [encryptSecret("JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP"),
       encryptSecret(JSON.stringify(["synthetic-backup-code"]))]);
  }
  registerHaOwnershipVerifier();
  await startHaRuntime();
  return { ok: true };
}

async function writeData(marker: string) {
  await writeFile(join(filesRoot, "hello.txt"), `hello ${marker}\n`);
  await pool.query(
    `INSERT INTO public.users(id, username, password_hash) VALUES ($1,$2,'synthetic-hash')
     ON CONFLICT (id) DO NOTHING`, [`e2e-${marker}`, `e2e-${marker}`]);
  return { ok: true };
}

async function readData() {
  const hello = await readFile(join(filesRoot, "hello.txt"), "utf8").catch(() => null);
  const users = await pool.query("SELECT username FROM public.users ORDER BY username");
  const settings = await pool.query(
    "SELECT tailscale_tailnet FROM public.settings WHERE id='singleton'");
  return {
    hello, users: users.rows.map(row => row.username),
    tailscaleTailnet: settings.rows[0]?.tailscale_tailnet ?? null,
  };
}

const commands: Record<string, (args: never) => Promise<unknown>> = {
  setup: (args: { label: string }) => setup(args.label),
  provision: async () => {
    const node = await provisionHaNode();
    return { nodeId: node.state.nodeId, role: node.state.role };
  },
  createCluster: async () => { await createHaCluster(); return getHaStatus(); },
  issueJoinCode: (args: { host: string; port: number }) => issueHaJoinCode(args),
  claim: (args: { code: string; autoSetup?: boolean; peerHost?: string }) => claimHaJoinCode(args.code, { autoSetup: args.autoSetup, peerHost: args.peerHost }),
  autoSetup: (args: { peerHost?: string; peerPort?: number } = {}) => runHaAutoSetup(args),
  grantConsent: () => grantHaAutoSetupConsent(),
  pending: () => pendingHaPeer(),
  saveConfig: (args: never) => buildAndSaveHaConfig(args),
  preflight: () => collectHaPreflight(),
  buildEvidence: (args: never) => buildHaEvidence(args),
  approve: async (args: never) => ({ receipt: await approveHaPeer(args) }),
  accept: async (args: never) => ({ acknowledgment: await acceptHaAdmission(args) }),
  acknowledge: async (args: never) => { await acknowledgeHaAdmission(args); return { ok: true }; },
  startListener: async (args: { host: string }) => {
    registerHaOwnershipVerifier();
    await startHaControlListenerService(args.host);
    return { ok: true };
  },
  sync: () => runHaSyncNow(),
  switchover: (args: { kind: "switchover" | "failback" }) => runHaSwitchover(args.kind),
  status: async () => { await refreshHaRuntime(); return getHaStatus(); },
  writeData: (args: { marker: string }) => writeData(args.marker),
  readData: () => readData(),
};

async function main() {
const lines = createInterface({ input: process.stdin });
for await (const line of lines) {
  if (!line.trim()) continue;
  const { id, command, args } = JSON.parse(line) as {
    id: number; command: string; args: never;
  };
  try {
    const result = await commands[command](args);
    process.stdout.write(`RESULT ${JSON.stringify({ id, ok: true, result })}\n`);
  } catch (error) {
    process.stdout.write(`RESULT ${JSON.stringify({
      id, ok: false,
      error: error instanceof Error ? `${error.name}: ${error.message}\n${error.stack ?? ""}` : String(error),
      code: (error as { code?: string }).code ?? null,
    })}\n`);
  }
}
}
void main();
