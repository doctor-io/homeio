import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inspectHaDatabase } from "../database-inventory";

// Explicit opt-in; fresh test databases on a dedicated loopback PostgreSQL
// instance. Never put real Homeio production credentials in this variable.
const testUrl = process.env.HOMEIO_HA_PG_TEST_URL;
let admin: Pool | undefined, first: Pool | undefined, second: Pool | undefined;
const names = ["ha_test_" + randomUUID().replaceAll("-", ""), "ha_test_" + randomUUID().replaceAll("-", "")];

async function freshDatabase(url: URL, name: string) {
  await admin!.query(`CREATE DATABASE "${name}"`);
  const dbUrl = new URL(url);
  dbUrl.pathname = "/" + name;
  const pool = new Pool({ connectionString: dbUrl.toString(), max: 1 });
  try {
    await migrate(drizzle(pool), { migrationsFolder: "drizzle" });
    return pool;
  } catch (error) {
    await pool.end();
    throw error;
  }
}

describe.skipIf(!testUrl)("HA actual PostgreSQL catalog compatibility (disposable loopback)", () => {
  beforeAll(async () => {
    const url = new URL(testUrl!);
    if (url.protocol !== "postgresql:" || url.hostname !== "127.0.0.1" ||
        url.username !== "ha_test" || !url.port || url.port === "5432" ||
        url.pathname !== "/postgres" || !url.password || url.search || url.hash) {
      throw new Error("Use a dedicated loopback PostgreSQL test role on a nondefault port.");
    }
    admin = new Pool({ connectionString: url.toString(), max: 1 });
    first = await freshDatabase(url, names[0]);
    second = await freshDatabase(url, names[1]);
  }, 60_000);
  afterAll(async () => {
    await first?.end();
    await second?.end();
    if (admin) {
      try { for (const name of names) await admin.query(`DROP DATABASE IF EXISTS "${name}"`); }
      finally { await admin.end(); }
    }
  }, 30_000);

  it("accepts matching freshly migrated schemas and detects structural drift", async () => {
    const baseline = await inspectHaDatabase(first!);
    expect(baseline.tables).toBe(31);
    expect(await inspectHaDatabase(second!)).toEqual(baseline);
    await second!.query("CREATE INDEX ha_test_drift ON public.users(username)");
    expect((await inspectHaDatabase(second!)).digest).not.toBe(baseline.digest);
    await second!.query("DROP INDEX public.ha_test_drift");
    expect(await inspectHaDatabase(second!)).toEqual(baseline);
  });

  it("rejects an unreviewed extra table and an empty migration ledger", async () => {
    await second!.query("CREATE TABLE public.ha_test_unknown (id integer)");
    await expect(inspectHaDatabase(second!)).rejects.toMatchObject({ code: "conflict" });
    await second!.query("DROP TABLE public.ha_test_unknown");
    await second!.query("DELETE FROM drizzle.__drizzle_migrations");
    await expect(inspectHaDatabase(second!)).rejects.toMatchObject({ code: "conflict" });
  });
});
