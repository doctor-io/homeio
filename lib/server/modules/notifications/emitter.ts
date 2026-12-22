import "server-only";

import type { McpApproval } from "@/lib/shared/contracts/mcp";
import type { NotificationRecord, NotificationSseEvent } from "@/lib/shared/contracts/notifications";

type NotificationSubscriber = (event: NotificationSseEvent) => void;

// On globalThis: background jobs (instrumentation.ts) and the stream route each load their own copy of this module.
const shared = globalThis as { __homeioNotificationSubscribers?: Set<NotificationSubscriber> };
const subscribers = (shared.__homeioNotificationSubscribers ??= new Set());

export function subscribeToNotifications(callback: NotificationSubscriber): () => void {
  subscribers.add(callback);
  return () => {
    subscribers.delete(callback);
  };
}

export function emitNotification(notification: NotificationRecord) {
  const event: NotificationSseEvent = { type: "notification.created", notification };
  for (const subscriber of subscribers) {
    subscriber(event);
  }
}

export function emitNotificationReadAll() {
  const event: NotificationSseEvent = { type: "notification.read-all" };
  for (const subscriber of subscribers) {
    subscriber(event);
  }
}

export function emitNotificationCleared() {
  const event: NotificationSseEvent = { type: "notification.cleared" };
  for (const subscriber of subscribers) {
    subscriber(event);
  }
}

/** Rides the notifications stream: the desktop already holds it open. */
export function emitMcpApprovals(pending: McpApproval[]) {
  const event: NotificationSseEvent = { type: "mcp.approvals", pending };
  for (const subscriber of subscribers) {
    subscriber(event);
  }
}
