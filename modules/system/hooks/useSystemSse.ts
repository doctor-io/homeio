"use client";

import { reloadBrowserWindow } from "@/lib/desktop/browser-reload";
import {
  readPersistedPowerActionState,
  writePersistedPowerActionState,
} from "@/lib/desktop/reboot-state";
import { identifyProcess, isSameProcess, type ProcessIdentity } from "@/lib/desktop/server-process";
import { subscribeToSystemStream } from "@/lib/desktop/system-stream";
import { dispatchSystemStreamStatus } from "@/lib/desktop/system-stream-status";
import type {
  SystemMetricsSnapshot,
  SystemPowerActionEvent,
} from "@/lib/shared/contracts/system";
import { queryKeys } from "@/lib/shared/query-keys";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { usePowerActionActive } from "@/modules/system/hooks/usePowerActionActive";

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

  useEffect(() => {
    if (!enabled || isPowerActionActive) return;

    let processBeforeHidden: ProcessIdentity | null = null;

    const onMetrics = (event: MessageEvent) => {
      const parsed = parseMetricsEvent(event.data);
      if (!parsed) return;

      // Homeio restarted while this tab was hidden, maybe on a new version:
      // the desktop still runs the old one.
      if (processBeforeHidden && !isSameProcess(processBeforeHidden, identifyProcess(parsed))) {
        reloadBrowserWindow();
      }
      processBeforeHidden = null;
      queryClient.setQueryData(queryKeys.systemMetrics, parsed);
    };

    // Another session started a reboot, update, restore... Show the same
    // recovery screen that session shows. Time it from arrival rather than the
    // server's startedAt, which a skewed client clock would misread.
    const onPowerAction = (event: MessageEvent) => {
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

    return subscribeToSystemStream(
      {
        open: () => dispatchSystemStreamStatus("connected"),
        error: () => dispatchSystemStreamStatus("disconnected"),
        "metrics.updated": onMetrics,
        "system.power-action": onPowerAction,
      },
      ({ wasHidden }) => {
        processBeforeHidden = wasHidden
          ? identifyProcess(queryClient.getQueryData<SystemMetricsSnapshot>(queryKeys.systemMetrics))
          : null;
      },
    );
  }, [enabled, isPowerActionActive, queryClient]);
}
