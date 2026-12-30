import "server-only";

import { randomUUID } from "node:crypto";
import { db } from "@/lib/server/db/drizzle";
import { notifications } from "@/lib/server/db/schema";
import type { NotificationCategory, NotificationKind, NotificationRecord } from "@/lib/shared/contracts/notifications";
import { desc, eq, inArray } from "drizzle-orm";
import { emitNotification, emitNotificationCleared, emitNotificationReadAll } from "./emitter";
import { dispatchWebhooks } from "./webhooks";
import { dispatchEmail } from "./email";
import { dispatchPush } from "./push";

const MAX_NOTIFICATIONS = 50;
const MAX_HISTORY = 500;

function toRecord(row: typeof notifications.$inferSelect): NotificationRecord {
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    kind: row.kind as NotificationKind,
    category: row.category as NotificationCategory,
    read: row.read,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listNotifications(): Promise<NotificationRecord[]> {
  return listRecent(MAX_NOTIFICATIONS);
}

export async function listNotificationHistory(): Promise<NotificationRecord[]> {
  return listRecent(MAX_HISTORY);
}

async function listRecent(limit: number): Promise<NotificationRecord[]> {
  const rows = await db
    .select()
    .from(notifications)
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(limit);
  return rows.map(toRecord);
}

export async function createNotification(input: {
  title: string;
  body: string;
  kind?: NotificationKind;
  category?: NotificationCategory;
}): Promise<NotificationRecord> {
  const id = randomUUID();
  const [row] = await db
    .insert(notifications)
    .values({
      id,
      title: input.title,
      body: input.body,
      kind: input.kind ?? "info",
      category: input.category ?? "other",
      read: false,
    })
    .returning();
  if (!row) throw new Error("Notification was not saved");

  const record = toRecord(row);
  emitNotification(record);

  // After the row and the stream, and last on purpose: these involve the
  // network, and a notification that exists must not wait on them — nor be
  // undone by them. Each one swallows its own errors.
  void dispatchWebhooks(record);
  void dispatchEmail(record);
  void dispatchPush(record);

  // Prune old rows non-blocking
  void pruneOldNotifications().catch(() => undefined);

  return record;
}

export async function markAllNotificationsRead(): Promise<void> {
  await db.update(notifications).set({ read: true }).where(eq(notifications.read, false));
  emitNotificationReadAll();
}

export async function clearAllNotifications(): Promise<void> {
  await db.delete(notifications);
  emitNotificationCleared();
}

async function pruneOldNotifications() {
  const older = db
    .select({ id: notifications.id })
    .from(notifications)
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .offset(MAX_HISTORY);
  await db.delete(notifications).where(inArray(notifications.id, older));
}
