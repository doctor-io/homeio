"use client";

import { useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "@/lib/shared/query-keys";
import { CurrentUserError, useCurrentUser } from "@/hooks/useCurrentUser";
import { useDesktopPreferences } from "@/hooks/useDesktopPreferences";
import { readLockState, writeLockState } from "@/lib/desktop/lock-state";
import { dispatchDesktopNotificationEvent } from "@/lib/desktop/notification-events";
import {
  clearPersistedPowerActionCompletion,
  readPersistedPowerActionCompletion,
} from "@/lib/desktop/reboot-state";
import {
  pushRecentCommandAction,
  readRecentCommandActions,
  type RecentCommandAction,
} from "@/lib/desktop/recent-actions";
import { appOpenUrl, type AppActionTarget } from "@/modules/apps/components/app-grid-presenters";
import { AppStore } from "@/modules/apps/components/app-store";
import { AppWindow } from "@/modules/apps/components/app-window/app-window";
import { AppLogsTab } from "@/modules/apps/components/app-window/app-logs-tab";
import type { AppWindowTab } from "@/modules/apps/components/app-window/app-window-model";
import { EmptyDesktop } from "@/modules/apps/components/empty-desktop";
import { DesktopApps } from "@/modules/shell/components/desktop-apps";
import { DesktopLinkDialog } from "@/modules/shell/components/desktop-link";
import { HomeEditBar } from "@/modules/shell/components/home-edit-bar";
import { StoreActionsProvider } from "@/modules/apps/hooks/StoreActionsContext";
import { useInstalledApps } from "@/modules/apps/hooks/useInstalledApps";
import { FileManager } from "@/modules/files/components/file-manager";
import { SETTINGS_SECTIONS } from "@/modules/settings/components/settings-model";
import {
  DESKTOP_WINDOWS,
  DESKTOP_WINDOWS_BY_ID,
  TASKBAR_PINNED,
  type DesktopWindowId,
} from "@/modules/shell/app-catalog";
import { SettingsPanel } from "@/modules/settings/components/settings";
import { useDesktopAppearance } from "@/modules/shell/hooks/useDesktopAppearance";
import { useRebootRecovery } from "@/modules/shell/hooks/useRebootRecovery";
import { useServerConnection } from "@/modules/shell/hooks/useServerConnection";
import { Monitor } from "@/modules/system/components/monitor";
import { PhotosApp } from "@/modules/photos/components/photos-app";
import { MachinesApp } from "@/modules/machines/components/machines-app";
import { MachineConsole } from "@/modules/machines/components/machine-console";
import type { Machine } from "@/lib/shared/contracts/machines";
import { DiskManager } from "@/modules/system/components/disk-manager";
import { NotificationsPanel } from "@/modules/system/components/notifications-panel";
import { CalendarWeatherPanel } from "@/modules/system/components/calendar-weather-panel";
import { DesktopWidgets } from "@/modules/system/components/desktop-widgets";
import { NotificationCenter } from "@/modules/system/components/notification-center";
import { useStatusBarData } from "@/modules/system/components/status-bar/use-status-bar-data";
import { useNetworkEventsSse } from "@/modules/system/hooks/useNetworkEventsSse";
import {
  DesktopTour,
  useDesktopTour,
} from "@/modules/shell/components/desktop-tour";
import { UpdateReminder } from "@/modules/system/components/update-reminder";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { resolveWallpaperSrc } from "@/lib/desktop/appearance";
import {
  EMPTY_WINDOWS,
  topWindow,
  windowManagerReducer,
  type WindowManagerState,
} from "@/modules/shell/window-manager/window-manager";
import { useExitTransition } from "@/modules/shell/hooks/useExitTransition";
import { useDoNotDisturb } from "@/modules/system/hooks/useNotifications";
import { SnapLayer } from "@/modules/shell/components/snap-layer";
import { snapStore } from "@/modules/shell/window-manager/snap";
import { toast } from "sonner";
import { ConnectionLostScreen } from "./connection-lost-screen";
import { DesktopMenu } from "./desktop-menu";
import { DesktopWallpaper } from "./desktop-wallpaper";
import { Launcher } from "./launcher";
import { SignInScreen } from "./sign-in-screen";
import { RebootOverlay } from "./reboot-overlay";
import { SessionLoadingScreen } from "./session-loading-screen";
import { Terminal, type TerminalAttachRequest } from "./terminal";
import { UpdateRecoveryScreen } from "./update-recovery-screen";
import { Taskbar, type TaskbarPanel } from "./taskbar";
import { AiApprovalDialog } from "./ai-approval-dialog";
import { Window } from "./window";

type DesktopWindowBody = {
  /** Extra condition beyond "is open" — app-settings needs a target first. */
  enabled?: boolean;
  /** Overrides the catalog title when it depends on runtime state. */
  title?: string;
  content: React.ReactNode;
};

/** Fallback for a close animation whose animationend never fires. */
const WINDOW_CLOSE_FALLBACK_MS = 260;
/** Window stacking starts above the desktop and widgets, below the taskbar. */
const WINDOW_Z_BASE = 100;

export function DesktopShell() {
  return (
    <StoreActionsProvider>
      <DesktopShellInner />
    </StoreActionsProvider>
  );
}

function DesktopShellInner() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const {
    data: currentUser,
    error: currentUserError,
    isLoading: isLoadingUser,
    isError: isCurrentUserError,
  } = useCurrentUser();

  const tour = useDesktopTour({
    hasSeenTour: currentUser?.hasSeenTour ?? true,
    isReady: Boolean(currentUser),
  });

  const [windows, dispatchWindows] = useReducer(
    windowManagerReducer<DesktopWindowId>,
    EMPTY_WINDOWS as WindowManagerState<DesktopWindowId>,
  );
  const [panel, setPanel] = useState<TaskbarPanel | null>(null);
  // "Edit home screen", from the desktop's right-click menu.
  const [editingHome, setEditingHome] = useState(false);
  const [addingLink, setAddingLink] = useState(false);
  const [isLocked, setIsLocked] = useState(false);
  const [isLockStateHydrated, setIsLockStateHydrated] = useState(false);
  const [settingsSectionRequest, setSettingsSectionRequest] = useState<
    string | null
  >(null);
  const [appStoreLaunchRequest, setAppStoreLaunchRequest] = useState<{
    nonce: number;
    search?: string;
    appId?: string;
  } | null>(null);
  const [recentActions, setRecentActions] = useState<RecentCommandAction[]>([]);
  const [filesOpenRequest, setFilesOpenRequest] = useState<{ nonce: number; path: string[] } | null>(null);
  const [terminalAttachRequest, setTerminalAttachRequest] =
    useState<TerminalAttachRequest>(null);
  // The installed app shown in the app window, and which of its tabs.
  const [appWindowTarget, setAppWindowTarget] = useState<{
    target: AppActionTarget;
    tab: AppWindowTab;
  } | null>(null);
  // The machine shown in the console window.
  const [consoleMachine, setConsoleMachine] = useState<Machine | null>(null);
  const terminalAttachIdRef = useRef(0);
  const closeTimersRef = useRef<Partial<Record<DesktopWindowId, number>>>({});
  const appStoreLaunchNonceRef = useRef(0);
  const {
    appearance,
    isAppearanceLoaded,
    updateAppearance,
    wallpapers,
    accentColors,
    resolvedTheme,
  } = useDesktopAppearance();
  const rebootRecovery = useRebootRecovery();
  const serverConnection = useServerConnection(
    rebootRecovery.isHydrated && !rebootRecovery.isActive,
  );
  // One notification feed for the taskbar badge and the panel, so marking the
  // list read clears the badge too.
  const statusBar = useStatusBarData();
  // Do not disturb hides the count; the notifications still wait in the panel.
  const { enabled: doNotDisturb } = useDoNotDisturb();
  const installedApps = useInstalledApps();
  useNetworkEventsSse(true);

  const launcher = useExitTransition(panel === "launcher");
  const calendar = useExitTransition(panel === "calendar");
  const notificationCenter = useExitTransition(panel === "notifications");

  useEffect(() => {
    if (typeof window === "undefined") return;
    setRecentActions(readRecentCommandActions(window.localStorage));
  }, []);

  const setLockState = useCallback((value: boolean) => {
    setIsLocked(value);
    if (value) setPanel(null);
    // The server holds the lock too, so clearing the browser's storage cannot skip it.
    if (value) void fetch("/api/auth/lock", { method: "POST" }).catch(() => undefined);
    if (typeof window !== "undefined") {
      writeLockState(window.localStorage, value);
    }
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;

    setIsLocked(readLockState(window.localStorage));
    setIsLockStateHydrated(true);
  }, []);

  // A reload after the browser's storage was cleared: the server still says locked.
  useEffect(() => {
    if (currentUser?.locked) setIsLocked(true);
  }, [currentUser?.locked]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!rebootRecovery.isHydrated || rebootRecovery.isActive) return;

    const completion = readPersistedPowerActionCompletion(window.localStorage);
    if (!completion) return;

    clearPersistedPowerActionCompletion(window.localStorage);

    if (completion.action === "update") {
      toast.success("Homeio update completed.");
      return;
    }

    if (completion.tone === "error" || completion.tone === "warning") {
      const title = completion.tone === "error" ? "Restore Failed" : "Restore Outcome Unknown";
      const message = completion.message ?? "The system action did not complete.";
      // Kept on screen until dismissed, and in the notification centre after:
      // this is the one place the person learns their machine is not in the
      // state they asked for.
      (completion.tone === "error" ? toast.error : toast.warning)(title, {
        description: message,
        duration: Infinity,
      });
      dispatchDesktopNotificationEvent({
        id: `power-action-${completion.action}-${completion.completedAt}`,
        title,
        message,
        kind: "backup-report",
      });
      return;
    }

    toast.success(completion.message ?? "System action completed.");
  }, [rebootRecovery.isActive, rebootRecovery.isHydrated]);

  useEffect(() => {
    if (rebootRecovery.isActive || !rebootRecovery.isHydrated) return;

    if (isCurrentUserError) {
      if (
        currentUserError instanceof CurrentUserError &&
        currentUserError.redirectTo
      ) {
        router.replace(currentUserError.redirectTo);
        return;
      }

      router.replace("/login");
    }
  }, [
    currentUserError,
    isCurrentUserError,
    rebootRecovery.isActive,
    rebootRecovery.isHydrated,
    router,
  ]);

  const rememberAction = useCallback((action: RecentCommandAction) => {
    if (typeof window === "undefined") return;
    setRecentActions(pushRecentCommandAction(window.localStorage, action));
  }, []);

  const openWindow = useCallback((id: DesktopWindowId) => {
    const timer = closeTimersRef.current[id];
    if (timer) {
      window.clearTimeout(timer);
      delete closeTimersRef.current[id];
    }
    setPanel(null);
    dispatchWindows({ type: "open", id });
  }, []);

  const finishClose = useCallback((id: DesktopWindowId) => {
    const timer = closeTimersRef.current[id];
    if (timer) {
      window.clearTimeout(timer);
      delete closeTimersRef.current[id];
    }
    dispatchWindows({ type: "closed", id });
    // Cleared once the close animation is over, so the window doesn't empty
    // itself while it is still fading out.
    if (id === "app") setAppWindowTarget(null);
    if (id === "machine-console") setConsoleMachine(null);
    if (id === "terminal") setTerminalAttachRequest(null);
    // A closed window gives its zone back; it opens floating next time.
    snapStore.release(id);
  }, []);

  const closeWindow = useCallback(
    (id: DesktopWindowId) => {
      if (!appearance.animationsEnabled) {
        finishClose(id);
        return;
      }
      dispatchWindows({ type: "close", id });
      // animationend normally finishes the close; this covers reduced motion,
      // where the animation is cut to nothing and may not fire.
      closeTimersRef.current[id] = window.setTimeout(
        () => finishClose(id),
        WINDOW_CLOSE_FALLBACK_MS,
      );
    },
    [appearance.animationsEnabled, finishClose],
  );

  useEffect(() => {
    const timers = closeTimersRef.current;
    return () => {
      Object.values(timers).forEach((timer) => window.clearTimeout(timer));
    };
  }, []);

  const openTool = useCallback(
    (id: DesktopWindowId) => {
      if (id === "terminal" && currentUser?.isDemoMode) {
        toast.info("Terminal is disabled in demo mode.");
        return;
      }
      const spec = DESKTOP_WINDOWS_BY_ID.get(id);
      // The app and console windows need a target; not something to reopen from the recent list.
      if (spec && id !== "app" && id !== "machine-console") {
        rememberAction({
          key: `window:${id}`,
          kind: "window",
          title: `Open ${spec.title}`,
          subtitle: spec.commandSubtitle,
          windowId: id,
        });
      }
      openWindow(id);
    },
    [currentUser?.isDemoMode, openWindow, rememberAction],
  );

  const openSettingsSection = useCallback(
    (sectionId: string) => {
      setSettingsSectionRequest(sectionId);
      const section = SETTINGS_SECTIONS.find(
        (entry) => entry.id === sectionId,
      );
      if (section) {
        rememberAction({
          key: `settings:${section.id}`,
          kind: "settings-section",
          title: section.label,
          subtitle: "Settings section",
          sectionId: section.id,
        });
      }
      openWindow("settings");
    },
    [openWindow, rememberAction],
  );

  const openContainerTerminal = useCallback(
    (container: string) => {
      terminalAttachIdRef.current += 1;
      setTerminalAttachRequest({
        id: terminalAttachIdRef.current,
        container,
      });
      openWindow("terminal");
    },
    [openWindow],
  );

  const openAppStoreSearch = useCallback(
    (input: { search: string; appId?: string }) => {
      appStoreLaunchNonceRef.current += 1;
      setAppStoreLaunchRequest({
        nonce: appStoreLaunchNonceRef.current,
        search: input.search,
        appId: input.appId,
      });
      rememberAction({
        key: input.appId
          ? `app-store:app:${input.appId}`
          : `app-store:search:${input.search.trim().toLowerCase()}`,
        kind: "app-store-search",
        title: input.appId ? input.search : `Search "${input.search}"`,
        subtitle: "App Store app result",
        search: input.search,
        appId: input.appId,
      });
      openWindow("app-store");
    },
    [openWindow, rememberAction],
  );

  const handleSelectRecentAction = useCallback(
    (action: RecentCommandAction) => {
      if (action.kind === "window") {
        openTool(action.windowId);
        return;
      }

      if (action.kind === "settings-section") {
        openSettingsSection(action.sectionId);
        return;
      }

      openAppStoreSearch({
        search: action.search,
        appId: action.appId,
      });
    },
    [openAppStoreSearch, openTool, openSettingsSection],
  );

  const togglePanel = useCallback((next: TaskbarPanel) => {
    setPanel((current) => (current === next ? null : next));
  }, []);

  // Shortcuts. The Super key on its own (⊞ on Windows and Linux, ⌘ on a Mac)
  // opens the launcher, as on every desktop: pressed and released with no
  // other key in between, so ⌘C and friends never trigger it. Ctrl/⌘ K is
  // kept as a second way in, Ctrl/⌘ L locks, Escape closes a panel.
  useEffect(() => {
    // When ⌘ went down: 0 when it doesn't count. ⌘ Tab back into the browser
    // ends with a ⌘ press and release the page sees as soon as it has focus,
    // so a press right after focus, or a long hold, is not the Super key.
    let superDownAt = 0;
    let focusedAt = 0;

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Meta" || event.key === "OS") {
        const now = performance.now();
        superDownAt = !event.repeat && now - focusedAt > 300 ? now : 0;
        return;
      }
      superDownAt = 0;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "l") {
        event.preventDefault();
        setLockState(true);
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPanel((current) => (current === "launcher" ? null : "launcher"));
        return;
      }
      if (event.key === "Escape") {
        setPanel(null);
      }
    }

    function handleKeyUp(event: KeyboardEvent) {
      if ((event.key === "Meta" || event.key === "OS") && superDownAt) {
        const held = performance.now() - superDownAt;
        superDownAt = 0;
        if (held < 700) setPanel((current) => (current === "launcher" ? null : "launcher"));
      }
    }

    function cancelSuper() {
      superDownAt = 0;
    }

    function handleFocus() {
      superDownAt = 0;
      focusedAt = performance.now();
    }

    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("keyup", handleKeyUp, true);
    window.addEventListener("pointerdown", cancelSuper, true);
    window.addEventListener("blur", cancelSuper);
    window.addEventListener("focus", handleFocus);
    document.addEventListener("visibilitychange", handleFocus);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("keyup", handleKeyUp, true);
      window.removeEventListener("pointerdown", cancelSuper, true);
      window.removeEventListener("blur", cancelSuper);
      window.removeEventListener("focus", handleFocus);
      document.removeEventListener("visibilitychange", handleFocus);
    };
  }, [setLockState]);

  const handleLogout = useCallback(async () => {
    try {
      await fetch("/api/auth/logout", {
        method: "POST",
      });
    } finally {
      setLockState(false);
      router.replace("/login");
      router.refresh();
    }
  }, [router, setLockState]);

  const handleUnlock = useCallback(
    async (password: string) => {
      const response = await fetch("/api/auth/unlock", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ password }),
      });

      if (!response.ok) {
        const json = (await response.json().catch(() => ({}))) as {
          error?: string;
        };
        throw new Error(json.error ?? "That password didn't work.");
      }
      // The cached user still says locked; refetch so it cannot lock the desktop again.
      void queryClient.invalidateQueries({ queryKey: queryKeys.currentUser });
      // The lock screen plays its hand-off animation, then calls onUnlocked.
    },
    [queryClient],
  );

  const focusedWindow = topWindow(windows);
  const taskbarEntry = useCallback(
    (id: DesktopWindowId) => {
      const spec = DESKTOP_WINDOWS_BY_ID.get(id)!;
      // The app window stands for one app: its name and logo, not "App".
      const app =
        id === "app" && appWindowTarget
          ? installedApps.data?.find((entry) => entry.id === appWindowTarget.target.appId)
          : undefined;
      return {
        id,
        title: id === "app" && appWindowTarget ? appWindowTarget.target.appName : id === "machine-console" && consoleMachine ? consoleMachine.name : spec.title,
        icon: spec.icon,
        logoUrl: app?.logoUrl ?? null,
        running: windows.order.includes(id) && !windows.closing.includes(id),
        active: focusedWindow === id,
        minimized: windows.minimized.includes(id),
      };
    },
    [appWindowTarget, consoleMachine, focusedWindow, installedApps.data, windows.closing, windows.minimized, windows.order],
  );
  const pinnedEntries = useMemo(() => TASKBAR_PINNED.map(taskbarEntry), [taskbarEntry]);
  const { pinnedApps } = useDesktopPreferences().preferences;
  const pinnedAppEntries = useMemo(
    () =>
      pinnedApps.flatMap((appId) => {
        const app = installedApps.data?.find((entry) => entry.id === appId);
        if (!app) return [];
        return [
          {
            id: app.id,
            title: app.name,
            icon: "apps" as const,
            logoUrl: app.logoUrl ?? null,
            running: app.status === "running" || app.status === "partial",
            active: false,
            minimized: false,
          },
        ];
      }),
    [installedApps.data, pinnedApps],
  );
  const otherEntries = useMemo(
    () =>
      windows.order
        .filter((id) => !TASKBAR_PINNED.includes(id) && !windows.closing.includes(id))
        .map(taskbarEntry),
    [taskbarEntry, windows.closing, windows.order],
  );

  if (!isLockStateHydrated || !rebootRecovery.isHydrated) {
    return <SessionLoadingScreen />;
  }

  if (rebootRecovery.isActive) {
    if (rebootRecovery.action === "update") {
      return (
        <UpdateRecoveryScreen
          manageRecovery={false}
          phaseOverride={rebootRecovery.phase}
        />
      );
    }

    return (
      <RebootOverlay
        action={rebootRecovery.action ?? "reboot"}
        phase={rebootRecovery.phase}
      />
    );
  }

  if (isLoadingUser) {
    return <SessionLoadingScreen />;
  }

  // What each window puts inside its frame. Everything else about a window —
  // title, icon, size — comes from DESKTOP_WINDOWS. Typing this as a full
  // Record means a window added to the catalog will not compile until it has
  // contents here.
  const windowBodies: Record<DesktopWindowId, DesktopWindowBody> = {
    files: {
      content: <FileManager openRequest={filesOpenRequest} />,
    },
    photos: {
      content: <PhotosApp />,
    },
    machines: {
      content: <MachinesApp onOpenConsole={(machine) => (setConsoleMachine(machine), openWindow("machine-console"))} onOpenFiles={() => openWindow("files")} />,
    },
    "machine-console": {
      enabled: consoleMachine !== null,
      title: consoleMachine?.name,
      content: consoleMachine ? <MachineConsole key={consoleMachine.id} machine={consoleMachine} /> : null,
    },
    settings: {
      content: (
        <SettingsPanel
          appearance={appearance}
          wallpaperOptions={wallpapers}
          accentOptions={accentColors}
          onAppearanceChange={updateAppearance}
          selectedSection={settingsSectionRequest}
          onOpenDiskManager={() => openWindow("disk-manager")}
          onOpenTerminal={() => openWindow("terminal")}
          onOpenFiles={() => openWindow("files")}
        />
      ),
    },
    monitor: {
      content: (
        <Monitor
          onOpenDiskManager={() => openWindow("disk-manager")}
          onOpenApp={(target, tab) => {
            setAppWindowTarget({ target, tab });
            openWindow("app");
          }}
          onOpenTerminal={(containerName) =>
            openContainerTerminal(containerName)
          }
        />
      ),
    },
    notifications: {
      content: <NotificationsPanel />,
    },
    "app-store": {
      content: (
        <AppStore
          launchRequest={appStoreLaunchRequest}
          onOpenNetworkSettings={() => openSettingsSection("network")}
        />
      ),
    },
    app: {
      enabled: appWindowTarget !== null,
      title: appWindowTarget?.target.appName,
      content:
        appWindowTarget?.target.unmanaged ? (
          <div className="flex h-full min-h-0 flex-col font-sans text-fg">
            <AppLogsTab
              key={appWindowTarget.target.appId}
              data={{
                appId: appWindowTarget.target.appId,
                containerName: appWindowTarget.target.containerName,
                logoUrl: null,
                name: appWindowTarget.target.appName,
              }}
            />
          </div>
        ) : appWindowTarget ? (
          <AppWindow
            key={appWindowTarget.target.appId}
            appId={appWindowTarget.target.appId}
            appName={appWindowTarget.target.appName}
            tab={appWindowTarget.tab}
            onTabChange={(tab) => setAppWindowTarget((current) => (current ? { ...current, tab } : current))}
            onOpenTerminal={(containerName) =>
              openContainerTerminal(containerName)
            }
            onClose={() => closeWindow("app")}
          />
        ) : null,
    },
    terminal: {
      content: <Terminal attachRequest={terminalAttachRequest} />,
    },
    "disk-manager": {
      content: <DiskManager />,
    },
  };

  return (
    <div
      className="relative h-screen w-screen overflow-hidden font-sans text-fg"
      // 100dvh, not 100vh: when the on-screen keyboard opens, the dynamic
      // viewport shrinks and the shell shrinks with it, so the focused input
      // stays visible. The h-screen class remains as the fallback for engines
      // that drop the dvh declaration.
      style={{ height: "100dvh" }}
    >
      <DesktopMenu
        wallpapers={wallpapers}
        current={appearance.wallpaper}
        widgetsEnabled={appearance.widgetsEnabled}
        onSelectWallpaper={(wallpaper) => updateAppearance({ wallpaper })}
        onToggleWidgets={(widgetsEnabled) => updateAppearance({ widgetsEnabled })}
        onEditHome={appearance.widgetsEnabled || appearance.desktopAppsEnabled ? () => setEditingHome(true) : undefined}
        onAddLink={appearance.desktopAppsEnabled ? () => setAddingLink(true) : undefined}
        onOpenSettings={openSettingsSection}
      >
        <DesktopWallpaper
          src={resolveWallpaperSrc(appearance.wallpaper, resolvedTheme)}
          ready={isAppearanceLoaded}
          animate={appearance.animationsEnabled}
        />
      </DesktopMenu>
      {addingLink ? <DesktopLinkDialog open onOpenChange={setAddingLink} /> : null}

      {currentUser?.isDemoMode && (
        <div className="absolute top-6 left-6 z-50 flex items-center gap-2 rounded-full bg-glass-strong px-3.5 py-2 text-sm font-bold shadow-[var(--shadow-card)] backdrop-blur-xl">
          <span className="size-2 rounded-full bg-accent-fill" />
          Demo <span className="font-semibold text-fg-2">· read-only</span>
        </div>
      )}

      {/* A brand-new server with nothing open greets you instead of a bare wallpaper. */}
      {installedApps.data?.length === 0 && windows.order.length === 0 && !currentUser?.isDemoMode ? (
        <div className="pointer-events-none absolute inset-x-0 top-0 bottom-[84px] z-10 flex items-center justify-center pb-[4vh]">
          <EmptyDesktop
            onOpenStore={(appId) => (appId ? openAppStoreSearch({ search: "", appId }) : openTool("app-store"))}
            onRestore={() => openSettingsSection("backup")}
          />
        </div>
      ) : (
        <>
          {appearance.desktopAppsEnabled ? (
            <DesktopApps
              beside={appearance.widgetsEnabled}
              editing={editingHome}
              order={appearance.desktopAppOrder}
              onReorder={(desktopAppOrder) => updateAppearance({ desktopAppOrder })}
              onOpenApp={(target, tab) => {
                setAppWindowTarget({ target, tab });
                openWindow("app");
              }}
              onOpenTerminal={({ containerName }) => openContainerTerminal(containerName)}
            />
          ) : null}
          {appearance.widgetsEnabled ? (
            <div className="absolute top-6 right-6 z-10 hidden min-[1100px]:block">
              <DesktopWidgets
                hideApps={appearance.desktopAppsEnabled}
                order={appearance.widgetOrder}
                hidden={appearance.hiddenWidgets}
                editing={editingHome}
                onReorder={(widgetOrder) => updateAppearance({ widgetOrder })}
                onHide={(id) => updateAppearance({ hiddenWidgets: [...appearance.hiddenWidgets, id] })}
                onOpen={(target) => {
                  if (target === "launcher") setPanel("launcher");
                  else if (target === "backups") openSettingsSection("backup");
                  else openTool(target);
                }}
              />
            </div>
          ) : null}
          {editingHome ? (
            <HomeEditBar
              removed={appearance.widgetsEnabled ? appearance.hiddenWidgets.filter((id) => !(id === "apps" && appearance.desktopAppsEnabled)) : []}
              onAdd={(id) => updateAppearance({ hiddenWidgets: appearance.hiddenWidgets.filter((hidden) => hidden !== id) })}
              onDone={() => setEditingHome(false)}
            />
          ) : null}
        </>
      )}

      {DESKTOP_WINDOWS.map((spec) => {
        const body = windowBodies[spec.id];
        const index = windows.order.indexOf(spec.id);
        if (index === -1) return null;
        if (body.enabled === false) return null;

        return (
          <Window
            key={spec.id}
            id={spec.id}
            title={body.title ?? spec.title}
            icon={spec.icon}
            state={
              windows.closing.includes(spec.id)
                ? "closing"
                : windows.minimized.includes(spec.id)
                  ? "minimized"
                  : "open"
            }
            isFocused={focusedWindow === spec.id}
            zIndex={WINDOW_Z_BASE + index}
            onFocus={() => dispatchWindows({ type: "focus", id: spec.id })}
            onClose={() => closeWindow(spec.id)}
            onMinimize={() => dispatchWindows({ type: "minimize", id: spec.id })}
            onClosed={() => finishClose(spec.id)}
            defaultWidth={spec.defaultWidth}
            defaultHeight={spec.defaultHeight}
            bare={spec.bare}
          >
            {body.content}
          </Window>
        );
      })}

      <SnapLayer
        isVisible={(id) =>
          windows.order.includes(id as DesktopWindowId) &&
          !windows.minimized.includes(id as DesktopWindowId) &&
          !windows.closing.includes(id as DesktopWindowId)
        }
      />

      {calendar.mounted || notificationCenter.mounted ? (
        <div
          aria-hidden
          className="absolute inset-0 z-[240]"
          onPointerDown={() => setPanel(null)}
        />
      ) : null}

      {calendar.mounted ? (
        <div className="absolute right-3 bottom-[92px] z-[250]">
          <CalendarWeatherPanel state={calendar.state} className="origin-[85%_100%]" onSetLocation={() => openSettingsSection("general")} />
        </div>
      ) : null}

      {notificationCenter.mounted ? (
        <div className="absolute top-3 right-3 bottom-[92px] z-[250] flex">
          <NotificationCenter
            state={notificationCenter.state}
            className="max-h-full origin-[90%_100%]"
            feed={statusBar}
            onOpenSettings={(section) => {
              if (section) openSettingsSection(section);
              else openTool("settings");
            }}
          />
        </div>
      ) : null}

      {launcher.mounted ? (
        <div className="absolute inset-0 z-[300]">
          <Launcher
            state={launcher.state}
            settingsSections={SETTINGS_SECTIONS}
            recentActions={recentActions}
            onClose={() => setPanel(null)}
            onOpenWindow={openTool}
            onOpenSettingsSection={openSettingsSection}
            onOpenAppStoreSearch={openAppStoreSearch}
            onSelectRecentAction={handleSelectRecentAction}
            onOpenApp={(target, tab) => {
              setAppWindowTarget({ target, tab });
              openWindow("app");
            }}
            onOpenFilesAt={(path) => {
              setFilesOpenRequest((current) => ({ nonce: (current?.nonce ?? 0) + 1, path }));
              openWindow("files");
            }}
            onOpenTerminal={({ containerName }) =>
              openContainerTerminal(containerName)
            }
          />
        </div>
      ) : null}

      {/* Not over the lock screen: whoever is at a locked screen may not be the owner. */}
      {isLocked ? null : <AiApprovalDialog />}
      <Taskbar
        pinned={pinnedEntries}
        apps={pinnedAppEntries}
        others={otherEntries}
        panel={panel}
        unreadCount={doNotDisturb ? 0 : statusBar.unreadCount}
        serverName={currentUser?.isDemoMode ? "homeio" : statusBar.serverName}
        onTogglePanel={togglePanel}
        onAppClick={(appId) => {
          setPanel(null);
          const app = installedApps.data?.find((entry) => entry.id === appId);
          if (!app) return;
          // Same link as the launcher's Open: the operator's own, else this host on the app's port.
          const url = appOpenUrl(app);
          if (url) {
            window.open(url, "_blank", "noopener,noreferrer");
            return;
          }
          setAppWindowTarget({
            target: { appId: app.id, appName: app.name, dashboardUrl: "", containerName: app.containerName ?? "" },
            tab: "overview",
          });
          openWindow("app");
        }}
        onWindowClick={(id) => {
          setPanel(null);
          const windowId = id as DesktopWindowId;
          if (!windows.order.includes(windowId)) {
            openTool(windowId);
            return;
          }
          dispatchWindows({ type: "taskbar", id: windowId });
        }}
      />

      <UpdateReminder
        enabled={!isLocked && !currentUser?.isDemoMode}
        onOpenDetails={() => openSettingsSection("updates")}
      />

      {isLocked && (
        <SignInScreen
          mode="unlock"
          wallpaper={appearance.wallpaper}
          username={currentUser?.username ?? null}
          onUnlock={handleUnlock}
          onUnlocked={() => setLockState(false)}
          onSignOut={handleLogout}
        />
      )}


      <DesktopTour open={tour.isOpen} onClose={tour.close} />

      {serverConnection.phase !== "online" ? (
        <ConnectionLostScreen
          phase={serverConnection.phase}
          isBrowserOffline={serverConnection.isBrowserOffline}
          lostSince={serverConnection.lostSince}
          serverRestarted={serverConnection.serverRestarted}
          runtime={serverConnection.runtime}
          logoSrc={serverConnection.logoSrc}
          onCheckNow={serverConnection.checkNow}
        />
      ) : null}
    </div>
  );
}
