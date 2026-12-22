/* @vitest-environment jsdom */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { writePersistedPowerActionCompletion } from "@/lib/desktop/reboot-state";
import { createTestQueryClient, createWrapper } from "@/test/query-client-wrapper";

const { toastSuccessMock, toastErrorMock, toastWarningMock } = vi.hoisted(() => ({
  toastSuccessMock: vi.fn(),
  toastErrorMock: vi.fn(),
  toastWarningMock: vi.fn(),
}));

const useCurrentUserMock = vi.fn();
const useDesktopAppearanceMock = vi.fn();
const useRebootRecoveryMock = vi.fn();
const useStoreCatalogMock = vi.fn();
const routerReplaceMock = vi.fn();
const routerRefreshMock = vi.fn();

class ResizeObserverMock {
  observe() {}
  unobserve() {}
  disconnect() {}
}

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    replace: routerReplaceMock,
    refresh: routerRefreshMock,
  }),
}));

vi.mock("@/hooks/useCurrentUser", () => ({
  CurrentUserError: class CurrentUserError extends Error {
    readonly status: number;
    readonly redirectTo?: string;

    constructor(message: string, status: number, redirectTo?: string) {
      super(message);
      this.name = "CurrentUserError";
      this.status = status;
      this.redirectTo = redirectTo;
    }
  },
  useCurrentUser: () => useCurrentUserMock(),
}));

vi.mock("@/modules/shell/hooks/useDesktopAppearance", () => ({
  useDesktopAppearance: () => useDesktopAppearanceMock(),
}));

vi.mock("@/modules/shell/hooks/useRebootRecovery", () => ({
  useRebootRecovery: () => useRebootRecoveryMock(),
}));

vi.mock("@/modules/apps/hooks/useStoreCatalog", () => ({
  useStoreCatalog: (...args: unknown[]) => useStoreCatalogMock(...args),
}));

vi.mock("sonner", () => ({
  toast: {
    success: toastSuccessMock,
    error: toastErrorMock,
    warning: toastWarningMock,
  },
}));

vi.mock("@/modules/apps/components/app-store", () => ({
  AppStore: () => <div>AppStore</div>,
}));
vi.mock("@/modules/apps/components/configurator/app-configurator-panel", () => ({
  AppConfiguratorPanel: () => <div>AppConfiguratorPanel</div>,
}));
vi.mock("@/modules/shell/components/launcher", () => ({
  Launcher: ({
    recentActions,
    onOpenWindow,
  }: {
    recentActions: { key: string; title: string; subtitle: string }[];
    onOpenWindow: (id: string) => void;
  }) => (
    <div data-testid="launcher">
      <ul data-testid="launcher-recent">
        {recentActions.map((action) => (
          <li key={action.key}>{`${action.title} · ${action.subtitle}`}</li>
        ))}
      </ul>
      <button onClick={() => onOpenWindow("monitor")}>Launch Monitor</button>
    </div>
  ),
}));
vi.mock("@/modules/system/components/desktop-widgets", () => ({
  DesktopWidgets: () => <div>DesktopWidgets</div>,
}));
vi.mock("@/modules/system/components/notification-center", () => ({
  NotificationCenter: () => <div>NotificationCenter</div>,
}));
vi.mock("@/modules/system/components/calendar-weather-panel", () => ({
  CalendarWeatherPanel: () => <div>CalendarWeatherPanel</div>,
}));
vi.mock("@/modules/system/components/status-bar/use-status-bar-data", () => ({
  useStatusBarData: () => ({
    notifications: [],
    unreadCount: 2,
    markAllRead: vi.fn(),
    clearNotifications: vi.fn(),
    serverName: "homeio-test",
  }),
}));
vi.mock("@/modules/system/hooks/useNetworkEventsSse", () => ({
  useNetworkEventsSse: () => undefined,
}));
vi.mock("@/modules/files/components/file-manager", () => ({
  FileManager: () => <div>FileManager</div>,
}));
vi.mock("@/modules/shell/components/sign-in-screen", () => ({
  SignInScreen: () => <div>SignInScreen</div>,
}));
vi.mock("@/modules/system/components/monitor", () => ({
  Monitor: () => <div>Monitor</div>,
}));
vi.mock("@/modules/settings/components/settings", () => ({
  SettingsPanel: () => <div>SettingsPanel</div>,
}));
vi.mock("@/modules/shell/components/terminal", () => ({
  Terminal: () => <div>Terminal</div>,
}));
vi.mock("@/modules/shell/components/window", () => ({
  Window: ({
    children,
    title,
    state,
    isFocused,
    onMinimize,
  }: {
    children: ReactNode;
    title: string;
    state: string;
    isFocused: boolean;
    onMinimize: () => void;
  }) => (
    <div data-testid={`window-${title}`} data-state={state} data-focused={String(isFocused)}>
      <button onClick={onMinimize}>Minimize {title}</button>
      {state !== "minimized" ? children : null}
    </div>
  ),
}));

import { DesktopShell } from "@/modules/shell/components/desktop-shell";

function renderDesktopShell() {
  const client = createTestQueryClient();
  return render(<DesktopShell />, {
    wrapper: createWrapper(client),
  });
}

describe("DesktopShell reboot handling", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    vi.stubGlobal("ResizeObserver", ResizeObserverMock);
    Element.prototype.scrollIntoView = vi.fn();
    useStoreCatalogMock.mockReturnValue({
      data: {
        apps: [
          {
            id: "grafana",
            name: "Grafana",
            description: "Dashboards and observability",
            platform: "linux",
            categories: ["Monitoring"],
            logoUrl: null,
            repositoryUrl: "https://example.com/grafana",
            stackFile: "grafana/docker-compose.yml",
            status: "not_installed",
            webUiPort: 3000,
            updateAvailable: false,
            localDigest: null,
            remoteDigest: null,
            image: null,
            sourceId: "official",
            sourceName: "Official",
            sourceKind: "official",
          },
        ],
        categories: [],
        featuredAppIds: [],
        recommendedAppIds: [],
        sourcePath: "/tmp/catalog.json",
        sources: [],
      },
      isLoading: false,
    });

    useDesktopAppearanceMock.mockReturnValue({
      appearance: {
        theme: "dark",
        wallpaper: "/images/1.jpg",
        accentColor: "oklch(0.72 0.14 190)",
        radius: 14,
        fontSize: "default",
        animationsEnabled: true,
      },
      isAppearanceLoaded: true,
      resolvedTheme: "dark",
      updateAppearance: vi.fn(),
      wallpapers: [],
      accentColors: [],
    });
  });

  it("shows reboot overlay when recovery state is active", async () => {
    useCurrentUserMock.mockReturnValue({
      data: undefined,
      error: null,
      isLoading: false,
      isError: false,
    });
    useRebootRecoveryMock.mockReturnValue({
      isHydrated: true,
      isActive: true,
      action: "reboot",
      phase: "waiting",
      startedAt: new Date().toISOString(),
    });

    renderDesktopShell();

    expect(
      screen.getByText("Waiting for server to restart…"),
    ).toBeTruthy();
    expect(screen.queryByText("Opening your desktop")).toBeNull();
  });

  it("suppresses login redirect while reboot recovery is active", async () => {
    useCurrentUserMock.mockReturnValue({
      data: undefined,
      error: new Error("network down"),
      isLoading: false,
      isError: true,
    });
    useRebootRecoveryMock.mockReturnValue({
      isHydrated: true,
      isActive: true,
      action: "factory-reset",
      phase: "reconnecting",
      startedAt: new Date().toISOString(),
    });

    renderDesktopShell();

    await waitFor(() => {
      expect(routerReplaceMock).not.toHaveBeenCalled();
    });
  });

  it("shows the Homeio update overlay while update recovery is active", () => {
    useCurrentUserMock.mockReturnValue({
      data: undefined,
      error: null,
      isLoading: false,
      isError: false,
    });
    useRebootRecoveryMock.mockReturnValue({
      isHydrated: true,
      isActive: true,
      action: "update",
      phase: "waiting",
      startedAt: new Date().toISOString(),
    });

    renderDesktopShell();

    expect(screen.getByText("Applying Homeio update...")).toBeTruthy();
  });

  it("shows the blurred session loading screen while the user is loading", () => {
    useCurrentUserMock.mockReturnValue({
      data: undefined,
      error: null,
      isLoading: true,
      isError: false,
    });
    useRebootRecoveryMock.mockReturnValue({
      isHydrated: true,
      isActive: false,
      action: null,
      phase: "reconnecting",
      startedAt: null,
    });

    renderDesktopShell();

    expect(screen.getByText("Opening your desktop")).toBeTruthy();
    expect(
      screen.getByText(
        "Restoring your windows and preferences, and reconnecting to Homeio.",
      ),
    ).toBeTruthy();
  });

  it("shows a success toast after an update completed", async () => {
    useCurrentUserMock.mockReturnValue({
      data: {
        id: "u1",
        username: "ahmed",
      },
      error: null,
      isLoading: false,
      isError: false,
    });
    useRebootRecoveryMock.mockReturnValue({
      isHydrated: true,
      isActive: false,
      action: null,
      phase: "reconnecting",
      startedAt: null,
    });

    writePersistedPowerActionCompletion(localStorage, {
      action: "update",
      completedAt: new Date().toISOString(),
    });

    renderDesktopShell();

    await waitFor(() => {
      expect(toastSuccessMock).toHaveBeenCalledWith("Homeio update completed.");
    });
    expect(localStorage.getItem("system.power.action.completed.v1")).toBeNull();
  });

  describe("after a restore", () => {
    function signedInAndRecovered() {
      useCurrentUserMock.mockReturnValue({
        data: { id: "u1", username: "ahmed" },
        error: null,
        isLoading: false,
        isError: false,
      });
      useRebootRecoveryMock.mockReturnValue({
        isHydrated: true,
        isActive: false,
        action: null,
        phase: "reconnecting",
        startedAt: null,
      });
    }

    it("keeps a failed restore on screen and in the notifications", async () => {
      signedInAndRecovered();
      const notifications: string[] = [];
      window.addEventListener("homeio:desktop-notification", (event) => {
        notifications.push((event as CustomEvent<{ title: string }>).detail.title);
      });
      writePersistedPowerActionCompletion(localStorage, {
        action: "restore",
        completedAt: new Date().toISOString(),
        tone: "error",
        message: "The restore from backup-x failed because the database dump in the archive does not load.",
      });

      renderDesktopShell();

      await waitFor(() => {
        expect(toastErrorMock).toHaveBeenCalledWith("Restore Failed", {
          description: "The restore from backup-x failed because the database dump in the archive does not load.",
          duration: Infinity,
        });
      });
      expect(toastSuccessMock).not.toHaveBeenCalled();
      expect(notifications).toContain("Restore Failed");
    });

    it("says what a restore that worked restored", async () => {
      signedInAndRecovered();
      writePersistedPowerActionCompletion(localStorage, {
        action: "restore",
        completedAt: new Date().toISOString(),
        tone: "success",
        message: "Restored from backup-x.",
      });

      renderDesktopShell();

      await waitFor(() => {
        expect(toastSuccessMock).toHaveBeenCalledWith("Restored from backup-x.");
      });
    });
  });

  function signedIn() {
    useCurrentUserMock.mockReturnValue({
      data: { id: "u1", username: "ahmed" },
      error: null,
      isLoading: false,
      isError: false,
    });
    useRebootRecoveryMock.mockReturnValue({
      isHydrated: true,
      isActive: false,
      action: null,
      phase: "reconnecting",
      startedAt: null,
    });
  }

  // A minimized window's button reads "App Store, minimized".
  const taskbarButton = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}(, minimized)?$`) });

  it("raises an open window from the taskbar instead of closing it", async () => {
    signedIn();
    renderDesktopShell();

    fireEvent.click(taskbarButton("App Store"));
    fireEvent.click(taskbarButton("Settings"));

    expect(await screen.findByText("AppStore")).toBeTruthy();
    expect(screen.getByTestId("window-Settings").dataset.focused).toBe("true");
    expect(taskbarButton("Settings").getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(taskbarButton("App Store"));

    expect(await screen.findByText("SettingsPanel")).toBeTruthy();
    expect(screen.getByTestId("window-App Store").dataset.focused).toBe("true");
    expect(taskbarButton("App Store").getAttribute("aria-pressed")).toBe("true");
  });

  it("clears the active window when the last visible one is minimized", () => {
    signedIn();
    renderDesktopShell();

    fireEvent.click(taskbarButton("App Store"));
    fireEvent.click(screen.getByRole("button", { name: "Minimize App Store" }));

    expect(screen.queryByText("AppStore")).toBeNull();
    expect(screen.getByTestId("window-App Store").dataset.state).toBe("minimized");
    expect(taskbarButton("App Store").getAttribute("aria-pressed")).toBe("false");
  });

  it("minimizes the top window from the taskbar, then restores it", async () => {
    signedIn();
    renderDesktopShell();

    fireEvent.click(taskbarButton("App Store"));
    fireEvent.click(taskbarButton("App Store"));
    expect(screen.queryByText("AppStore")).toBeNull();

    fireEvent.click(taskbarButton("App Store"));
    expect(await screen.findByText("AppStore")).toBeTruthy();
    expect(taskbarButton("App Store").getAttribute("aria-pressed")).toBe("true");
  });

  it("opens the launcher with Cmd+K and with the Super key alone", () => {
    signedIn();
    renderDesktopShell();

    fireEvent.keyDown(window, { key: "k", metaKey: true });
    expect(screen.getByTestId("launcher")).toBeTruthy();
    expect(taskbarButton("All apps").getAttribute("aria-expanded")).toBe("true");

    fireEvent.keyDown(window, { key: "Escape" });
    expect(taskbarButton("All apps").getAttribute("aria-expanded")).toBe("false");

    fireEvent.keyDown(window, { key: "Meta", metaKey: true });
    fireEvent.keyUp(window, { key: "Meta" });
    expect(taskbarButton("All apps").getAttribute("aria-expanded")).toBe("true");
  });

  it("does not open the launcher for a Super shortcut like ⌘C", () => {
    signedIn();
    renderDesktopShell();

    fireEvent.keyDown(window, { key: "Meta", metaKey: true });
    fireEvent.keyDown(window, { key: "c", metaKey: true });
    fireEvent.keyUp(window, { key: "Meta" });

    expect(screen.queryByTestId("launcher")).toBeNull();
  });

  it("does not open the launcher for the ⌘ release that ends ⌘ Tab back into the page", () => {
    signedIn();
    renderDesktopShell();

    fireEvent.focus(window);
    fireEvent.keyDown(window, { key: "Meta", metaKey: true });
    fireEvent.keyUp(window, { key: "Meta" });

    expect(screen.queryByTestId("launcher")).toBeNull();
  });

  it("remembers windows opened from the taskbar for the launcher", async () => {
    signedIn();
    renderDesktopShell();

    fireEvent.click(taskbarButton("App Store"));
    fireEvent.click(taskbarButton("All apps"));

    expect(screen.getByTestId("launcher-recent").textContent).toContain(
      "Open App Store · Browse and install apps",
    );

    fireEvent.click(screen.getByRole("button", { name: "Launch Monitor" }));
    expect(await screen.findByText("Monitor")).toBeTruthy();
  });

  it("shows the unread count on the notifications button", () => {
    signedIn();
    renderDesktopShell();

    expect(screen.getByRole("button", { name: /notifications and quick settings, 2 new$/ })).toBeTruthy();
  });
});
