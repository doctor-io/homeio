import { getTableColumns, getTableName, is, Table } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import * as schema from "@/lib/server/db/schema";
import { inspectHaDatabase } from "../database-inventory";

const columns = Object.values(schema).filter(value => is(value, Table)).flatMap(table =>
  Object.values(getTableColumns(table)).map(column => ({
    table: getTableName(table), column: column.name, kind: "r", persistence: "p", fact: "[1,\"text\"]",
  })));
const facts = [{ fact: '["database",16,"UTF8"]' }, { fact: '["migration","test",1]' }];
function fake(rows = columns, structure = facts) {
  const query = vi.fn(async (sql: string) => {
    if (sql.includes('AS "table"')) return { rows };
    if (sql.includes(") items LIMIT")) return { rows: structure };
    return { rows: [] };
  });
  const release = vi.fn();
  const pool = { connect: async () => ({ query, release }) } as unknown as Pick<Pool, "connect">;
  return { pool, query, release };
}

describe("HA local database catalog inventory", () => {
  it("uses a read-only repeatable read transaction and deterministic digest", async () => {
    const first = fake(), second = fake([...columns].reverse(), [...facts].reverse());
    const one = await inspectHaDatabase(first.pool);
    expect(one).toMatchObject({ tables: 31, columns: columns.length });
    expect(await inspectHaDatabase(second.pool)).toEqual(one);
    expect(first.query.mock.calls[0][0]).toBe("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    expect(first.query.mock.calls.at(-1)?.[0]).toBe("COMMIT");
    expect(first.release).toHaveBeenCalledWith(false);
  });

  it("detects metadata and migration differences", async () => {
    const first = await inspectHaDatabase(fake().pool);
    const changed = columns.map((row, i) => i === 0 ? { ...row, fact: "[1,\"integer\"]" } : row);
    expect((await inspectHaDatabase(fake(changed).pool)).digest).not.toBe(first.digest);
    expect((await inspectHaDatabase(fake(columns, [facts[0], { fact: '["migration","different",1]' }]).pool)).digest).not.toBe(first.digest);
  });

  it("fails closed on unsupported or missing relations and disposes failed connections", async () => {
    for (const rows of [columns.slice(1), [...columns, { ...columns[0], table: "unknown" }],
      columns.map((row, i) => i === 0 ? { ...row, kind: "v" } : row)]) {
      const db = fake(rows);
      await expect(inspectHaDatabase(db.pool)).rejects.toMatchObject({ code: "conflict" });
      expect(db.query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");
      expect(db.release).toHaveBeenCalledWith(true);
    }
  });

  it("rejects an empty migration ledger and a failed connection without exposing details", async () => {
    await expect(inspectHaDatabase(fake(columns, [facts[0]]).pool)).rejects.toMatchObject({ code: "conflict" });
    const pool = { connect: async () => { throw new Error("private connection"); } } as unknown as Pick<Pool, "connect">;
    await expect(inspectHaDatabase(pool)).rejects.toMatchObject({ code: "conflict" });
  });

  it("sanitizes a catalog error and rolls back", async () => {
    const db = fake();
    db.query.mockRejectedValueOnce(new Error("private server detail"));
    await expect(inspectHaDatabase(db.pool)).rejects.toMatchObject({ code: "conflict" });
    expect(db.query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");
    expect(db.release).toHaveBeenCalledWith(true);
  });
});
