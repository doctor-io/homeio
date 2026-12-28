import "server-only";

import { and, eq } from "drizzle-orm";
import { db } from "@/lib/server/db/drizzle";
import { sessions, users, type StoredPasskey } from "@/lib/server/db/schema";

export async function getPasskeyUser(id: string) {
  const [user] = await db.select({
    id: users.id, username: users.username, passwordHash: users.passwordHash,
    totpEnabled: users.totpEnabled, totpSecret: users.totpSecret, passkeys: users.passkeys,
  }).from(users).where(eq(users.id, id)).limit(1);
  return user ?? null;
}
export type PasskeyUser = NonNullable<Awaited<ReturnType<typeof getPasskeyUser>>>;

function unchanged(user: PasskeyUser) {
  return and(eq(users.id, user.id), eq(users.totpEnabled, true),
    eq(users.totpSecret, user.totpSecret!), eq(users.passwordHash, user.passwordHash),
    eq(users.passkeys, user.passkeys));
}

// Refuse a stale write after password/TOTP enrollment or credential changes.
export async function replacePasskeys(user: PasskeyUser, passkeys: StoredPasskey[]) {
  if (!user.totpSecret || !user.totpEnabled) return false;
  const rows = await db.update(users).set({ passkeys }).where(unchanged(user)).returning({ id: users.id });
  return rows.length === 1;
}

/** Counter update and session issuance succeed together or neither does. */
export async function completePasskeySession(user: PasskeyUser, passkeys: StoredPasskey[], session: { id: string; expiresAt: Date }) {
  if (!user.totpSecret || !user.totpEnabled) return false;
  return db.transaction(async tx => {
    const rows = await tx.update(users).set({ passkeys }).where(unchanged(user)).returning({ id: users.id });
    if (rows.length !== 1) return false;
    await tx.insert(sessions).values({ ...session, userId: user.id });
    return true;
  });
}
