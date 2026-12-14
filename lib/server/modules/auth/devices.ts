import "server-only";

import { and, desc, eq, gt, lt, ne } from "drizzle-orm";
import { db } from "@/lib/server/db/drizzle";
import { sessions, signInEvents, users } from "@/lib/server/db/schema";
import { hashPassword, verifyPassword } from "@/lib/server/modules/auth/password";
import { getClientIp } from "@/lib/server/modules/auth/rate-limit";
import { syncSambaLoginInBackground } from "@/lib/server/modules/files/samba-login";
import { AuthError, validatePassword } from "@/lib/server/modules/auth/service";
import type { SignedInDevice, SignInEvent } from "@/lib/shared/contracts/auth";

// Settings › Users › Signed-in devices, Security › Recent sign-ins, and the
// password change. A session learns its device from the requests it makes.

const TOUCH_EVERY_MS = 5 * 60_000;
const SIGN_IN_DAYS = 30;
const lastTouched = new Map<string, number>();

const userAgentOf = (request: Request) => request.headers.get("user-agent")?.slice(0, 300) ?? null;
const ipOf = (request: Request) => {
  const ip = getClientIp(request);
  return ip === "unknown" ? null : ip;
};

/** Records the device and address behind a session, at most every 5 minutes per session. */
export function touchSession(sessionId: string, request: Request) {
  const now = Date.now();
  if (now - (lastTouched.get(sessionId) ?? 0) < TOUCH_EVERY_MS) return;
  lastTouched.set(sessionId, now);
  // ponytail: a per-process map; several server processes would only touch a bit more often.
  void db
    .update(sessions)
    .set({ userAgent: userAgentOf(request), ip: ipOf(request), lastSeenAt: new Date(now) })
    .where(eq(sessions.id, sessionId))
    .catch(() => undefined);
}

export async function listSignedInDevices(userId: string, currentSessionId: string): Promise<SignedInDevice[]> {
  const rows = await db
    .select()
    .from(sessions)
    .where(and(eq(sessions.userId, userId), gt(sessions.expiresAt, new Date())))
    .orderBy(desc(sessions.lastSeenAt));
  return rows
    .map((row) => ({
      id: row.id,
      userAgent: row.userAgent,
      ip: row.ip,
      signedInAt: row.createdAt.toISOString(),
      lastSeenAt: (row.lastSeenAt ?? row.createdAt).toISOString(),
      current: row.id === currentSessionId,
    }))
    .sort((left, right) => Number(right.current) - Number(left.current));
}

/** Signs one other device out. The current one signs out with Sign out. */
export async function removeSignedInDevice(userId: string, sessionId: string, currentSessionId: string) {
  if (sessionId === currentSessionId) throw new AuthError("Use Sign out for this browser", 400);
  const removed = await db
    .delete(sessions)
    .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId)))
    .returning({ id: sessions.id });
  if (removed.length === 0) throw new AuthError("That device is already signed out", 404);
  lastTouched.delete(sessionId);
}

export async function recordSignIn(request: Request, username: string, outcome: "success" | "failed" | "blocked") {
  await db.insert(signInEvents).values({
    username: username.slice(0, 80),
    ip: ipOf(request),
    userAgent: userAgentOf(request),
    outcome,
  });
  // ponytail: pruned on write; a month of sign-ins is small enough not to need a job.
  await db.delete(signInEvents).where(lt(signInEvents.at, new Date(Date.now() - SIGN_IN_DAYS * 86_400_000)));
}

export async function listSignIns(limit = 8): Promise<SignInEvent[]> {
  const rows = await db.select().from(signInEvents).orderBy(desc(signInEvents.at)).limit(limit);
  return rows.map((row) => ({
    at: row.at.toISOString(),
    username: row.username,
    ip: row.ip,
    userAgent: row.userAgent,
    outcome: row.outcome === "success" || row.outcome === "blocked" ? row.outcome : "failed",
  }));
}

/** New password, after the current one. Every other device is signed out. */
export async function changePassword(params: {
  userId: string;
  currentSessionId: string;
  currentPassword: string;
  newPassword: string;
}) {
  const [user] = await db.select({ username: users.username, passwordHash: users.passwordHash }).from(users).where(eq(users.id, params.userId));
  if (!user || !(await verifyPassword(params.currentPassword, user.passwordHash))) {
    throw new AuthError("The current password is not right", 401);
  }
  validatePassword(params.newPassword);
  await db
    .update(users)
    .set({ passwordHash: await hashPassword(params.newPassword), passwordChangedAt: new Date() })
    .where(eq(users.id, params.userId));
  await db.delete(sessions).where(and(eq(sessions.userId, params.userId), ne(sessions.id, params.currentSessionId)));
  syncSambaLoginInBackground(user.username, params.newPassword);
}
