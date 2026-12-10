import "server-only";

import { createHash, randomBytes } from "node:crypto";
import { desc, eq, gt, lt, sql } from "drizzle-orm";
import { db } from "@/lib/server/db/drizzle";
import { mcpActivity, mcpKeys, settings } from "@/lib/server/db/schema";
import type { McpActivityEntry, McpKey, McpScope } from "@/lib/shared/contracts/mcp";

const scopeOf = (value: string): McpScope => (value === "act" ? "act" : "read");

// Keys for AI assistants (Settings › Integrations › AI assistants). The key is
// shown once when it is made; only its SHA-256 is stored, so a leaked database
// does not leak working keys. The scope (read, or read and act) is set when the
// key is made and never changes: acting needs a new key.

const PREFIX = "hio_mcp_";
const ACTIVITY_DAYS = 7;

const hash = (key: string) => createHash("sha256").update(key).digest("hex");

export async function isMcpEnabled() {
  const [row] = await db.select({ enabled: settings.mcpEnabled }).from(settings).limit(1);
  return row?.enabled ?? true;
}

export async function setMcpEnabled(enabled: boolean) {
  await db
    .insert(settings)
    .values({ id: "singleton", mcpEnabled: enabled })
    .onConflictDoUpdate({ target: settings.id, set: { mcpEnabled: enabled, updatedAt: sql`NOW()` } });
}

export async function listMcpKeys(): Promise<McpKey[]> {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const [rows, counts] = await Promise.all([
    db.select().from(mcpKeys).orderBy(desc(mcpKeys.createdAt)),
    db
      .select({ keyId: mcpActivity.keyId, count: sql<number>`count(*)::int` })
      .from(mcpActivity)
      .where(gt(mcpActivity.at, since))
      .groupBy(mcpActivity.keyId),
  ]);
  const today = new Map(counts.map((row) => [row.keyId, Number(row.count) || 0]));
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    keyHint: row.keyHint,
    scope: scopeOf(row.scope),
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    requestsToday: today.get(row.id) ?? 0,
  }));
}

/** Makes a key; the returned `key` is the only time it exists in clear. */
export async function createMcpKey(name: string, scope: McpScope = "read"): Promise<{ key: string; record: McpKey }> {
  const key = PREFIX + randomBytes(24).toString("hex");
  const id = randomBytes(9).toString("base64url");
  const [row] = await db
    .insert(mcpKeys)
    .values({ id, name: name.trim().slice(0, 80) || "AI assistant", keyHash: hash(key), keyHint: key.slice(-4), scope })
    .returning();
  return {
    key,
    record: {
      id: row.id,
      name: row.name,
      keyHint: row.keyHint,
      scope: scopeOf(row.scope),
      createdAt: row.createdAt.toISOString(),
      lastUsedAt: null,
      requestsToday: 0,
    },
  };
}

export async function deleteMcpKey(id: string) {
  await db.delete(mcpKeys).where(eq(mcpKeys.id, id));
}

/** The key behind an Authorization header, or null; marks it used. */
export async function findMcpKey(authorization: string | null) {
  const token = authorization?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!token || !token.startsWith(PREFIX)) return null;
  const [row] = await db
    .update(mcpKeys)
    .set({ lastUsedAt: sql`NOW()` })
    .where(eq(mcpKeys.keyHash, hash(token)))
    .returning({ id: mcpKeys.id, name: mcpKeys.name, scope: mcpKeys.scope });
  return row ?? null;
}

export async function recordMcpActivity(keyId: string, tool: string, detail: string | null) {
  await db.insert(mcpActivity).values({ keyId, tool, detail });
  // ponytail: pruned on write; a week of calls is small enough not to need a job.
  await db.delete(mcpActivity).where(lt(mcpActivity.at, new Date(Date.now() - ACTIVITY_DAYS * 86_400_000)));
}

export async function listMcpActivity(limit = 20): Promise<McpActivityEntry[]> {
  const rows = await db
    .select({ at: mcpActivity.at, tool: mcpActivity.tool, detail: mcpActivity.detail, keyName: mcpKeys.name })
    .from(mcpActivity)
    .innerJoin(mcpKeys, eq(mcpKeys.id, mcpActivity.keyId))
    .orderBy(desc(mcpActivity.at))
    .limit(limit);
  return rows.map((row) => ({ at: row.at.toISOString(), tool: row.tool, detail: row.detail, keyName: row.keyName }));
}
