import "server-only";

import { logServerAction } from "@/lib/server/logging/logger";
import {
  subscribeToHelperEvents,
  type NetworkHelperError,
} from "@/lib/server/modules/network/helper-client";
import type { NetworkEvent } from "@/lib/shared/contracts/network";

type Subscriber = (event: NetworkEvent) => void;

const subscribers = new Set<Subscriber>();
let latestNetworkEvent: NetworkEvent | null = null;
let unsubscribeHelper: (() => void) | null = null;
let reconnectTimer: NodeJS.Timeout | null = null;
let bridgeStarted = false;
let reconnectStreak = 0;
let bridgeLoggedAt = 0;

function emit(event: NetworkEvent) {
  latestNetworkEvent = event;
  for (const subscriber of subscribers) {
    subscriber(event);
  }
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  // Optional host service: exponential backoff to 5 minutes instead of a
  // 2-second retry/log spam loop when the DBus helper is absent.
  reconnectStreak += 1;
  const delay = Math.min(5 * 60_000, 2_000 * 2 ** Math.min(reconnectStreak - 1, 7));
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectHelperStream();
  }, delay);
  reconnectTimer.unref?.();
}

function connectHelperStream() {
  if (!bridgeStarted) return;
  if (unsubscribeHelper) return;

  unsubscribeHelper = subscribeToHelperEvents(
    (event) => {
      reconnectStreak = 0;
      emit(event);
    },
    {
      onError: (error) => {
        unsubscribeHelper = null;

        const helperError = error as NetworkHelperError | Error;
        if (Date.now() - bridgeLoggedAt < 5 * 60_000) {
          if (subscribers.size > 0) scheduleReconnect();
          return;
        }
        bridgeLoggedAt = Date.now();
        logServerAction({
          level: "warn",
          layer: "service",
          action: "network.events.bridge",
          status: "info",
          message: "Network helper is not available on this computer (expected in Docker); retrying with backoff",
          error: helperError,
        });

        if (subscribers.size > 0) {
          scheduleReconnect();
        }
      },
    },
  );
}

function ensureBridgeStarted() {
  if (bridgeStarted) return;
  bridgeStarted = true;
  connectHelperStream();
}

function stopBridge() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  if (unsubscribeHelper) {
    unsubscribeHelper();
    unsubscribeHelper = null;
  }

  bridgeStarted = false;
}

export function getLatestNetworkEvent() {
  return latestNetworkEvent;
}

export function subscribeToNetworkEvents(subscriber: Subscriber) {
  subscribers.add(subscriber);
  ensureBridgeStarted();

  return () => {
    subscribers.delete(subscriber);
    if (subscribers.size === 0) {
      stopBridge();
    }
  };
}
