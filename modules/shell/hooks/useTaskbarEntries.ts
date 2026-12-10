"use client";

import { useCallback, useMemo } from "react";
import { useDesktopPreferences } from "@/hooks/useDesktopPreferences";
import type { Machine } from "@/lib/shared/contracts/machines";
import type { AppActionTarget } from "@/modules/apps/components/app-grid-presenters";
import { useInstalledApps } from "@/modules/apps/hooks/useInstalledApps";
import {
  DESKTOP_WINDOWS_BY_ID,
  TASKBAR_PINNED,
  type DesktopWindowId,
} from "@/modules/shell/app-catalog";
import type { TaskbarWindow } from "@/modules/shell/components/taskbar";
import {
  topWindow,
  type WindowManagerState,
} from "@/modules/shell/window-manager/window-manager";

/** The taskbar's three groups: pinned tools, pinned apps, and the other open windows. */
export function useTaskbarEntries(
  windows: WindowManagerState<DesktopWindowId>,
  appWindowTarget: AppActionTarget | null,
  consoleMachine: Machine | null,
) {
  const installedApps = useInstalledApps();
  const { pinnedApps } = useDesktopPreferences().preferences;
  const focusedWindow = topWindow(windows);

  const windowTitle = useCallback(
    (id: DesktopWindowId) => {
      if (id === "app" && appWindowTarget) return appWindowTarget.appName;
      if (id === "machine-console" && consoleMachine) return consoleMachine.name;
      return DESKTOP_WINDOWS_BY_ID.get(id)!.title;
    },
    [appWindowTarget, consoleMachine],
  );

  const taskbarEntry = useCallback(
    (id: DesktopWindowId): TaskbarWindow => {
      // The app window stands for one app: its name and logo, not "App".
      const app =
        id === "app" && appWindowTarget
          ? installedApps.data?.find((entry) => entry.id === appWindowTarget.appId)
          : undefined;
      return {
        id,
        title: windowTitle(id),
        icon: DESKTOP_WINDOWS_BY_ID.get(id)!.icon,
        logoUrl: app?.logoUrl ?? null,
        running: windows.order.includes(id) && !windows.closing.includes(id),
        active: focusedWindow === id,
        minimized: windows.minimized.includes(id),
      };
    },
    [appWindowTarget, focusedWindow, installedApps.data, windowTitle, windows.closing, windows.minimized, windows.order],
  );

  const pinned = useMemo(() => TASKBAR_PINNED.map(taskbarEntry), [taskbarEntry]);
  const apps = useMemo(
    () =>
      pinnedApps.flatMap((appId): TaskbarWindow[] => {
        const app = installedApps.data?.find((entry) => entry.id === appId);
        if (!app) return [];
        return [
          {
            id: app.id,
            title: app.name,
            icon: "apps",
            logoUrl: app.logoUrl ?? null,
            running: app.status === "running" || app.status === "partial",
            active: false,
            minimized: false,
          },
        ];
      }),
    [installedApps.data, pinnedApps],
  );
  const others = useMemo(
    () =>
      windows.order
        .filter((id) => !TASKBAR_PINNED.includes(id) && !windows.closing.includes(id))
        .map(taskbarEntry),
    [taskbarEntry, windows.closing, windows.order],
  );

  return { pinned, apps, others, focusedWindow };
}
