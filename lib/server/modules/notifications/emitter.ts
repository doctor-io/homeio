import "server-only";

import type { NotificationRecord, NotificationSseEvent } from "@/lib/shared/contracts/notifications";

type NotificationSubscriber = (event: NotificationSseEvent) => void;

declare global {
  var __homeioNotificationSubscribers: Set<NotificationSubscriber> | undefined;
}

// instrumentation.ts (scheduled tasks, disk health alerts) and the SSE route
// are bundled separately, each with its own copy of this module. Keep one set
// of subscribers on globalThis, or a notification created in the background
// would never reach a dashboard that is already open.
const subscribers = (globalThis.__homeioNotificationSubscribers ??= new Set<NotificationSubscriber>());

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
