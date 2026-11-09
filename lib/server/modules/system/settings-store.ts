import "server-only";

import { eq } from "drizzle-orm";
import { db } from "@/lib/server/db/drizzle";
import { settings } from "@/lib/server/db/schema";
import { decryptSecret, encryptSecret } from "@/lib/server/modules/files/secrets";

type Row = typeof settings.$inferSelect;
type Column = Exclude<keyof Row, "id">;

/** One column of the settings row. */
export async function readSetting<K extends Column>(column: K): Promise<Row[K] | undefined> {
  const [row] = await db.select().from(settings).where(eq(settings.id, "singleton")).limit(1);
  return row?.[column];
}

export async function writeSetting<K extends Column>(column: K, value: Row[K]) {
  await db
    .insert(settings)
    .values({ id: "singleton", [column]: value })
    .onConflictDoUpdate({ target: settings.id, set: { [column]: value, updatedAt: new Date() } });
}

/** A secret column: encrypted JSON text, null when unset or no longer readable (rotated key). */
export function openSecret(stored: string | null | undefined): string | null {
  if (!stored) return null;
  try {
    return decryptSecret(JSON.parse(stored));
  } catch {
    return null;
  }
}

export const sealSecret = (plain: string | null) => (plain ? JSON.stringify(encryptSecret(plain)) : null);
