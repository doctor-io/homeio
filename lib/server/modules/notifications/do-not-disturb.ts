import "server-only";

import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/server/db/drizzle";
import { settings } from "@/lib/server/db/schema";

export async function readDoNotDisturb(): Promise<boolean> {
  const [row] = await db
    .select({ doNotDisturb: settings.doNotDisturb })
    .from(settings)
    .where(eq(settings.id, "singleton"))
    .limit(1);
  return row?.doNotDisturb ?? false;
}

export async function writeDoNotDisturb(enabled: boolean): Promise<void> {
  await db.execute(sql`
    INSERT INTO settings (id, appearance_json, do_not_disturb, updated_at)
    VALUES ('singleton', '{}', ${enabled}, NOW())
    ON CONFLICT (id) DO UPDATE SET do_not_disturb = ${enabled}, updated_at = NOW()
  `);
}
