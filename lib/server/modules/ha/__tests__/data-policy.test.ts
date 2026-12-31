import { getTableColumns, getTableName, is, Table } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import * as schema from "@/lib/server/db/schema";
import { assertDataPolicyCoverage, settingDisposition, tableDisposition } from "../data-policy";

const inventory = Object.values(schema).filter(value => is(value, Table)).map(table => ({
  name: getTableName(table),
  columns: Object.values(getTableColumns(table)).map(column => column.name),
}));

describe("HA explicit data classification", () => {
  it("covers the actual Drizzle schema including every mixed settings field", () => {
    expect(inventory.length).toBeGreaterThan(20);
    expect(() => assertDataPolicyCoverage(inventory)).not.toThrow();
    for (const column of inventory.find(table => table.name === "settings")!.columns) {
      expect(["shared", "local", "adapter", "derived"]).toContain(settingDisposition(column));
    }
  });

  it("fails closed on any added, removed, duplicate or changed table/column", () => {
    expect(() => assertDataPolicyCoverage([...inventory, { name: "new", columns: ["id"] }])).toThrow();
    expect(() => assertDataPolicyCoverage(inventory.slice(1))).toThrow();
    expect(() => assertDataPolicyCoverage([...inventory, inventory[0]])).toThrow();
    const changed = inventory.map(table => table.name === "settings" ?
      { ...table, columns: [...table.columns, "new_secret"] } : table);
    expect(() => assertDataPolicyCoverage(changed)).toThrow();
    const duplicate = inventory.map(table => table.name === "users" ?
      { ...table, columns: [...table.columns.slice(1), table.columns[1]] } : table);
    expect(() => assertDataPolicyCoverage(duplicate)).toThrow();
  });

  it("keeps pairing, node identity and runtime credentials out of blind copy; sessions use the reviewed adapter", () => {
    expect(tableDisposition("sessions")).toBe("adapter");
    expect(tableDisposition("pairing_codes")).toBe("local");
    expect(tableDisposition("users")).toBe("adapter");
    expect(tableDisposition("file_versions")).toBe("adapter");
    expect(tableDisposition("app_stacks")).toBe("adapter");
    expect(settingDisposition("telemetry_instance_id")).toBe("local");
    expect(settingDisposition("vpn_json")).toBe("local");
    expect(settingDisposition("cloudflare_tunnel_enabled")).toBe("adapter");
    expect(settingDisposition("cloudflare_tunnel_token_ciphertext")).toBe("adapter");
    expect(() => tableDisposition("__proto__")).toThrow();
    expect(() => settingDisposition("new_secret")).toThrow();
  });
});
