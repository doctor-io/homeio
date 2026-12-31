import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { describe, expect, it } from "vitest";
import { activateStagedDatabase } from "../activation";
import { stagingDatabaseName } from "../database-stage-guard";

const testUrl = process.env.HOMEIO_HA_PG_TEST_URL;

describe.skipIf(!testUrl)("HA real PostgreSQL activation primitive (disposable database)", () => {
  it("fences connections, atomically rolls back a failed rename and preserves old data on success", async () => {
    const url = new URL(testUrl!);
    if (url.protocol !== "postgresql:" || url.hostname !== "127.0.0.1" ||
        url.username !== "ha_test" || !url.port || url.port === "5432" ||
        url.pathname !== "/postgres" || !url.password || url.search || url.hash) {
      throw new Error("Use a dedicated loopback PostgreSQL test role on a nondefault port.");
    }
    const checkpointId = randomUUID();
    const production = "ha_test_live_" + checkpointId.slice(0, 8);
    const stage = stagingDatabaseName(checkpointId);
    const preserved = production + "_pre_ha_" + checkpointId.replaceAll("-", "").slice(0, 12);
    const maintenance = new Client({ connectionString: testUrl });
    const clientFor = (name: string) => {
      const connection = new URL(url);
      connection.pathname = "/" + name;
      return new Client({ connectionString: connection.toString() });
    };
    const seed = async (name: string, value: string) => {
      await maintenance.query(`CREATE DATABASE "${name}"`);
      const client = clientFor(name);
      await client.connect();
      try {
        await client.query("CREATE TABLE activation_probe(value text NOT NULL)");
        await client.query("INSERT INTO activation_probe VALUES ($1)", [value]);
      } finally { await client.end(); }
    };
    const query = (sql: string, params?: unknown[]) => maintenance.query(sql, params);
    const rows = async () => (await maintenance.query(
      "SELECT datname AS name, datallowconn AS allowed FROM pg_database WHERE datname = ANY($1::text[]) ORDER BY datname",
      [[production, stage, preserved]],
    )).rows;
    const read = async (database: string) => {
      const client = clientFor(database);
      await client.connect();
      try { return (await client.query("SELECT value FROM activation_probe")).rows[0]?.value; }
      finally { await client.end(); }
    };
    await maintenance.connect();
    try {
      await seed(production, "old");
      await seed(stage, "new");
      const initial = await rows();
      const options = { query, checkpointId, productionDatabase: production, verifiedMarkerCheckpointId: checkpointId };
      await expect(activateStagedDatabase({ ...options, verifiedMarkerCheckpointId: randomUUID() })).rejects.toThrow();
      expect(await rows()).toEqual(initial);

      const active = clientFor(production);
      active.on("error", () => undefined);
      await active.connect();
      try {
        await expect(activateStagedDatabase({
          ...options,
          query: async (sql, params) => {
            if (sql.startsWith(`ALTER DATABASE "${stage}" RENAME`)) throw new Error("injected rename failure");
            return query(sql, params);
          },
        })).rejects.toThrow("injected rename failure");
      } finally { await active.end().catch(() => undefined); }
      expect(await rows()).toEqual([
        { name: production, allowed: false }, { name: stage, allowed: false },
      ].sort((a, b) => a.name.localeCompare(b.name)));
      await expect(activateStagedDatabase(options)).resolves.toEqual({ preservedDatabase: preserved, stageDatabase: stage });
      expect(await read(production)).toBe("new");
      expect((await rows()).find(row => row.name === preserved)?.allowed).toBe(false);
      await maintenance.query(`ALTER DATABASE "${preserved}" ALLOW_CONNECTIONS true`);
      expect(await read(preserved)).toBe("old");
      await expect(activateStagedDatabase(options)).rejects.toThrow();
    } finally {
      try {
        for (const name of [production, stage, preserved]) await maintenance.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      } finally { await maintenance.end(); }
    }
  }, 60_000);
});
