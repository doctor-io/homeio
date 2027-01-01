import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Pool } from "pg";
import { afterAll, describe, expect, it } from "vitest";

/**
 * REAL two-node end-to-end test (opt-in): two separate Node processes, each
 * a full HA node stack with its own state dir/identity, its own PostgreSQL
 * database, its own files root, talking pinned mTLS over loopback.
 * Flow: create -> join code -> claim (auto-setup consent) -> ONE automated
 * setup action (auto-config + preflight both + evidence + admission
 * receipt/ack over pinned setup channel + dynamic listeners) -> sync ->
 * switchover (DB swap + files + quarantine) -> new writes -> reverse sync
 * (reconcile) -> failback. Plus negative cases. Manual JSON flow remains
 * covered by unit tests.
 *
 * Run with a disposable PostgreSQL whose admin URL can CREATE DATABASE:
 *   HOMEIO_HA_E2E_PG_ADMIN_URL=postgres://user:pass@127.0.0.1:55432/postgres \
 *   npm run test -- lib/server/modules/ha/__tests__/two-node-e2e.integration.test.ts
 * This does NOT replace two-host LAN/Tailscale/power-loss acceptance tests.
 */
const adminUrl = process.env.HOMEIO_HA_E2E_PG_ADMIN_URL;

type Reply = { id: number; ok: boolean; result?: never; error?: string; code?: string };

const allStderr: string[] = [];
class NodeProcess {
  private nextId = 1;
  private pending = new Map<number, (reply: Reply) => void>();
  private buffer = "";
  readonly stderr: string[] = [];
  constructor(private child: ChildProcess) {
    child.stdout!.setEncoding("utf8");
    child.stdout!.on("data", (chunk: string) => {
      this.buffer += chunk;
      let index;
      while ((index = this.buffer.indexOf("\n")) >= 0) {
        const line = this.buffer.slice(0, index);
        this.buffer = this.buffer.slice(index + 1);
        if (!line.startsWith("RESULT ")) continue;
        const reply = JSON.parse(line.slice(7)) as Reply;
        this.pending.get(reply.id)?.(reply);
        this.pending.delete(reply.id);
      }
    });
    child.on("exit", (code) => {
      for (const resolve of this.pending.values()) {
        resolve({ id: 0, ok: false, error: `node process exited (${code}): ${this.stderr.join("").slice(-2000)}` });
      }
      this.pending.clear();
    });
    child.stderr!.setEncoding("utf8");
    child.stderr!.on("data", (chunk: string) => { this.stderr.push(chunk); allStderr.push(chunk); });
  }
  async call<T>(command: string, args: unknown = {}): Promise<T> {
    const id = this.nextId++;
    const reply = await new Promise<Reply>((resolve, reject) => {
      this.pending.set(id, resolve);
      setTimeout(() => reject(new Error(
        `${command} timed out; stderr: ${this.stderr.join("").slice(-2000)}`)), 120_000);
      this.child.stdin!.write(JSON.stringify({ id, command, args }) + "\n");
    });
    if (!reply.ok) throw new Error(`${command} failed: ${reply.error} (${reply.code}) stderr: ${allStderr.join("").split("\n").filter(l=>l.includes("[ha]")||l.includes("Error")).join(" | ").slice(-5000)}`);
    return reply.result as T;
  }
  async callExpectFail(command: string, args: unknown = {}): Promise<string> {
    try {
      await this.call(command, args);
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    throw new Error(`${command} unexpectedly succeeded`);
  }
  stop() { this.child.kill("SIGTERM"); }
}

describe.skipIf(!adminUrl)("HA real two-node end-to-end (two processes, real PG/mTLS/files)", () => {
  let root: string;
  const nodes: NodeProcess[] = [];
  const databases: string[] = [];

  afterAll(async () => {
    for (const node of nodes) node.stop();
    if (adminUrl && databases.length) {
      const admin = new Pool({ connectionString: adminUrl, max: 1 });
      for (const name of databases) {
        await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`).catch(() => undefined);
      }
      await admin.end().catch(() => undefined);
    }
    if (root) await rm(root, { recursive: true, force: true });
  });

  it("enrolls, admits, syncs, fails over, reverse-syncs and fails back", async () => {
    root = await mkdtemp(join(process.env.HOMEIO_HA_E2E_ROOT ?? tmpdir(), "homeio-ha-e2e-"));
    const admin = new Pool({ connectionString: adminUrl, max: 1 });
    const suffix = randomBytes(4).toString("hex");
    const dbA = `ha_e2e_a_${suffix}`, dbB = `ha_e2e_b_${suffix}`;
    databases.push(dbA, dbB);
    await admin.query(`CREATE DATABASE "${dbA}"`);
    await admin.query(`CREATE DATABASE "${dbB}"`);
    await admin.end();
    const urlFor = (db: string) => {
      const url = new URL(adminUrl!); url.pathname = `/${db}`; return url.toString();
    };
    const spawnNode = async (label: string, database: string) => {
      const dir = join(root, label);
      const filesRoot = join(dir, "files");
      await mkdir(filesRoot, { recursive: true });
      const child = spawn(process.execPath,
        ["--import", "tsx",
         "lib/server/modules/ha/__tests__/fixtures/ha-node-harness.ts"],
        {
          cwd: process.cwd(),
          env: {
            ...process.env,
            NODE_ENV: "test",
            DATABASE_URL: urlFor(database),
            NO_PROXY: `${process.env.NO_PROXY ?? ""},127.0.0.2`,
            no_proxy: `${process.env.no_proxy ?? ""},127.0.0.2`,
            HOMEIO_HA_ENABLED: "true",
            HOMEIO_HA_STATE_DIR: join(dir, "ha-state"),
            HOMEIO_HA_LISTEN_HOST: label === "b" ? "127.0.0.2" : "127.0.0.1",
            HOMEIO_HA_LISTEN_PORT: label === "b" ? "47841" : "47831",
            HOMEIO_HA_DOCKER_API: "1.45",
            HOMEIO_HA_ALLOW_EPHEMERAL_FS: "true",
            HA_E2E_FILES_ROOT: filesRoot,
            FILES_ROOT: filesRoot,
            STORE_STACKS_ROOT: join(dir, "stacks"),
            STORE_APP_DATA_ROOT: join(dir, "app-data"),
            AUTH_SESSION_SECRET: `e2e-session-secret-${label}-0123456789`,
            FILES_CREDENTIALS_KEY: randomBytes(32).toString("base64"),
            LOG_TO_FILE: "false",
          },
          stdio: ["pipe", "pipe", "pipe"],
        });
      const node = new NodeProcess(child);
      nodes.push(node);
      await node.call("setup", { label });
      return { node, dir, filesRoot };
    };
    const a = await spawnNode("a", dbA);
    const b = await spawnNode("b", dbB);
    const bootstrapPort = 47830;

    // Create + join WITHOUT automated-setup consent (the older-build
    // pairing), then recover: approve must fail before the standby
    // grants consent, and succeed after grant + standby IP entry.
    const statusA = await a.node.call<{ nodeId: string; role: string }>("createCluster");
    expect(statusA.role).toBe("primary");
    const issued = await a.node.call<{ code: string; invitationId: string }>(
      "issueJoinCode", { host: "127.0.0.1", port: bootstrapPort });
    await b.node.callExpectFail("claim", { code: "not-a-real-join-code" });
    await b.node.call("claim", { code: issued.code, autoSetup: false, peerHost: "127.0.0.1" });
    // Duplicate claim by the SAME node identity is an idempotent local ack.
    await b.node.call("claim", { code: issued.code, autoSetup: false, peerHost: "127.0.0.1" });
    const pending = await a.node.call<{ invitationId: string; nodeId: string }>("pending");
    expect(pending.invitationId).toBe(issued.invitationId);
    // No consent yet: entering the standby IP alone must not fabricate it.
    const noGrant = await a.node.callExpectFail("autoSetup",
      { peerHost: "127.0.0.2", peerPort: 47841 });
    expect(noGrant).toMatch(/Allow automated setup|setup listener/);
    // Standby admin grants consent (durable + setup listener), then the
    // primary approves by entering the standby IP.
    await b.node.call("grantConsent");
    const auto = await a.node.call<{ allowed: boolean; generation: number }>("autoSetup",
      { peerHost: "127.0.0.2", peerPort: 47841 });
    expect(auto.allowed).toBe(true);
    expect(auto.generation).toBe(2);
    expect((await b.node.call<{ role: string }>("status")).role).toBe("standby");
    await b.node.callExpectFail("switchover", { kind: "switchover" }); // standby cannot

    // Ordinary sync over the dynamically started listeners; standby data
    // stays staged, not live.
    const sync = await a.node.call<{ checkpointDigest: string; bytes: number }>("sync");
    expect(sync.bytes).toBeGreaterThan(0);
    const stagedB = await b.node.call<{ hello: string | null; users: string[] }>("readData");
    expect(stagedB.hello).toBeNull(); // not activated yet
    expect(stagedB.users).toEqual([]);

    // Manual switchover: B promotes, activates DB + files, A quarantined.
    await a.node.call("switchover", { kind: "switchover" });
    const statusB2 = await b.node.call<{ role: string; sharedWrites: boolean }>("status");
    expect(statusB2.role).toBe("primary");
    expect(statusB2.sharedWrites).toBe(true);
    const liveB = await b.node.call<{
      hello: string; users: string[]; tailscaleTailnet: string;
    }>("readData");
    expect(liveB.hello).toBe("hello from A v1\n");
    expect(liveB.users).toContain("e2e-admin");
    expect(liveB.tailscaleTailnet).toBe("b-local.invalid"); // node-local preserved
    const statusA2 = await a.node.call<{ role: string; sharedWrites: boolean }>("status");
    expect(statusA2.role).toBe("quarantined");
    expect(statusA2.sharedWrites).toBe(false);

    // New writes on B, reverse sync reconciles A to standby, then failback.
    await b.node.call("writeData", { marker: "from-b" });
    await b.node.call("sync");
    expect((await a.node.call<{ role: string }>("status")).role).toBe("standby");
    await b.node.call("switchover", { kind: "failback" });
    const statusA3 = await a.node.call<{ role: string; sharedWrites: boolean }>("status");
    expect(statusA3.role).toBe("primary");
    expect(statusA3.sharedWrites).toBe(true);
    const liveA = await a.node.call<{
      hello: string; users: string[]; tailscaleTailnet: string;
    }>("readData");
    expect(liveA.hello).toBe("hello from-b\n");
    expect(liveA.users).toContain("e2e-from-b");
    expect(liveA.users).toContain("e2e-admin");
    expect(liveA.tailscaleTailnet).toBe("a-local.invalid");
    expect((await b.node.call<{ role: string }>("status")).role).toBe("quarantined");
  }, 600_000);
});
