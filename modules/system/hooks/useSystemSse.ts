"use client";

import {
  readPersistedPowerActionState,
  writePersistedPowerActionState,
} from "@/lib/desktop/reboot-state";
import { dispatchSystemStreamStatus } from "@/lib/desktop/system-stream-status";
import type {
  SystemMetricsSnapshot,
  SystemPowerActionEvent,
} from "@/lib/shared/contracts/system";
import { queryKeys } from "@/lib/shared/query-keys";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { usePowerActionActive } from "@/modules/system/hooks/usePowerActionActive";

type ConnectionStatus = "connecting" | "connected" | "disconnected";

// The browser only retries on its own after a dropped connection. An error
// response (a 502 from nginx, a 530 from Cloudflare while Homeio is down)
// closes the stream for good, so reopen it ourselves.
const REOPEN_CLOSED_STREAM_MS = 3_000;

function parseMetricsEvent(rawData: string): SystemMetricsSnapshot | null {
  try {
    return JSON.parse(rawData) as SystemMetricsSnapshot;
  } catch {
    return null;
  }
}

export function useSystemSse(enabled = true) {
  const queryClient = useQueryClient();
  const isPowerActionActive = usePowerActionActive();
  const [status, setStatus] = useState<ConnectionStatus>(
    enabled && !isPowerActionActive ? "connecting" : "disconnected",
  );
  const [openAttempt, setOpenAttempt] = useState(0);

  useEffect(() => {
    if (!enabled || isPowerActionActive) {
      setStatus("disconnected");
      return;
    }

    const eventSource = new EventSource("/api/v1/system/stream");
    let reopenTimer: ReturnType<typeof setTimeout> | null = null;

    eventSource.onopen = () => {
      setStatus("connected");
      dispatchSystemStreamStatus("connected");
    };

    const metricsListener = (event: MessageEvent) => {
      const parsed = parseMetricsEvent(event.data);
      if (!parsed) {
        return;
      }

      queryClient.setQueryData(queryKeys.systemMetrics, parsed);
    };

    // Another session started a reboot, update, restore... Show the same
    // recovery screen that session shows. Time it from arrival rather than the
    // server's startedAt, which a skewed client clock would misread.
    const powerActionListener = (event: MessageEvent) => {
      let payload: SystemPowerActionEvent;
      try {
        payload = JSON.parse(event.data) as SystemPowerActionEvent;
      } catch {
        return;
      }

      if (readPersistedPowerActionState(window.localStorage)) return;

      writePersistedPowerActionState(window.localStorage, {
        action: payload.action,
        startedAt: new Date().toISOString(),
      });
    };

    const errorListener = () => {
      setStatus("disconnected");
      dispatchSystemStreamStatus("disconnected");

      if (eventSource.readyState === EventSource.CLOSED && !reopenTimer) {
        reopenTimer = setTimeout(() => {
          setOpenAttempt((attempt) => attempt + 1);
        }, REOPEN_CLOSED_STREAM_MS);
      }
    };

    eventSource.addEventListener("metrics.updated", metricsListener);
    eventSource.addEventListener("system.power-action", powerActionListener);
    eventSource.addEventListener("error", errorListener);

    return () => {
      eventSource.removeEventListener("metrics.updated", metricsListener);
      eventSource.removeEventListener("system.power-action", powerActionListener);
      eventSource.removeEventListener("error", errorListener);
      eventSource.close();
      if (reopenTimer) clearTimeout(reopenTimer);
      setStatus("disconnected");
    };
  }, [enabled, isPowerActionActive, openAttempt, queryClient]);

  return { status };
}
