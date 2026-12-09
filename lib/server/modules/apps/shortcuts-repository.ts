import "server-only";

import { randomUUID } from "node:crypto";
import { asc, eq, sql } from "drizzle-orm";
import { db } from "@/lib/server/db/drizzle";
import { desktopShortcuts } from "@/lib/server/db/schema";
import { logServerAction } from "@/lib/server/logging/logger";
import type { DesktopShortcut } from "@/lib/shared/contracts/shortcuts";
import type { ParsedDesktopShortcutInput } from "@/lib/shared/shortcut-input";

const MISSING_TABLE_MESSAGE = "desktop_shortcuts table is missing. Run `npm run db:init`.";

function toRecord(row: typeof desktopShortcuts.$inferSelect): DesktopShortcut {
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    port: row.port,
    iconUrl: row.iconUrl,
    createdAt: row.createdAt.toISOString(),
  };
}

function toValues(input: ParsedDesktopShortcutInput) {
  const url = input.url?.trim() || null;
  return {
    name: input.name.trim(),
    url,
    // The schema allows only one of them; keep the row consistent anyway.
    port: url ? null : (input.port ?? null),
    iconUrl: input.iconUrl?.trim() || null,
  };
}

async function hasShortcutsTable() {
  const check = await db.execute<{ table_exists: string | null }>(
    sql`SELECT to_regclass('public.desktop_shortcuts') AS table_exists`,
  );
  return Boolean(check.rows[0]?.table_exists);
}

/** Every shortcut, oldest first, so a new one lands at the end of the desktop. */
export async function listDesktopShortcuts(): Promise<DesktopShortcut[]> {
  try {
    if (!(await hasShortcutsTable())) return [];
    const rows = await db.select().from(desktopShortcuts).orderBy(asc(desktopShortcuts.createdAt));
    return rows.map(toRecord);
  } catch (error) {
    // A database hiccup must not empty the desktop of the real apps.
    logServerAction({
      level: "warn",
      layer: "service",
      action: "apps.shortcuts.list",
      status: "error",
      message: "Could not read desktop shortcuts",
      error,
    });
    return [];
  }
}

export async function createDesktopShortcut(input: ParsedDesktopShortcutInput): Promise<DesktopShortcut> {
  if (!(await hasShortcutsTable())) throw new Error(MISSING_TABLE_MESSAGE);
  const [row] = await db
    .insert(desktopShortcuts)
    .values({ id: randomUUID(), ...toValues(input) })
    .returning();
  if (!row) throw new Error("The new desktop shortcut was not saved");
  return toRecord(row);
}

/** Null when no shortcut has that id. */
export async function updateDesktopShortcut(
  id: string,
  input: ParsedDesktopShortcutInput,
): Promise<DesktopShortcut | null> {
  if (!(await hasShortcutsTable())) throw new Error(MISSING_TABLE_MESSAGE);
  const [row] = await db
    .update(desktopShortcuts)
    .set({ ...toValues(input), updatedAt: sql`NOW()` })
    .where(eq(desktopShortcuts.id, id))
    .returning();
  return row ? toRecord(row) : null;
}

/** False when no shortcut has that id. */
export async function deleteDesktopShortcut(id: string): Promise<boolean> {
  if (!(await hasShortcutsTable())) throw new Error(MISSING_TABLE_MESSAGE);
  const rows = await db
    .delete(desktopShortcuts)
    .where(eq(desktopShortcuts.id, id))
    .returning({ id: desktopShortcuts.id });
  return rows.length > 0;
}
