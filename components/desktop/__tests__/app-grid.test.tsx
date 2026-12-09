/* @vitest-environment jsdom */

import { fireEvent, render as rtlRender, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTestQueryClient } from "@/test/query-client-wrapper";

const {
  useStoreActionsMock,
  useInstalledAppsMock,
  useStoreCatalogMock,
  useUnmanagedContainersMock,
  useDesktopShortcutsMock,
  removeShortcutMock,
  saveShortcutMock,
} = vi.hoisted(() => ({
  useDesktopShortcutsMock: vi.fn(),
  removeShortcutMock: vi.fn(),
  saveShortcutMock: vi.fn(),
  useStoreActionsMock: vi.fn(),
  useInstalledAppsMock: vi.fn(),
  useStoreCatalogMock: vi.fn(),
  useUnmanagedContainersMock: vi.fn(),
}));

vi.mock("@/modules/apps/hooks/useStoreActions", () => ({
  useStoreActions: (...args: unknown[]) => useStoreActionsMock(...args),
}));
vi.mock("@/modules/apps/hooks/useInstalledApps", () => ({
  useInstalledApps: (...args: unknown[]) => useInstalledAppsMock(...args),
}));
vi.mock("@/modules/apps/hooks/useStoreCatalog", () => ({
  useStoreCatalog: (...args: unknown[]) => useStoreCatalogMock(...args),
}));
vi.mock("@/modules/apps/hooks/useUnmanagedContainers", () => ({
  useUnmanagedContainers: (...args: unknown[]) => useUnmanagedContainersMock(...args),
}));

vi.mock("@/modules/apps/hooks/useDesktopShortcuts", () => ({
  useDesktopShortcuts: (...args: unknown[]) => useDesktopShortcutsMock(...args),
  useRemoveDesktopShortcut: () => ({ mutateAsync: removeShortcutMock }),
  useSaveDesktopShortcut: () => ({
    mutateAsync: saveShortcutMock,
    reset: vi.fn(),
    isPending: false,
    error: null,
  }),
}));

import { AppGrid } from "@/modules/apps/components/app-grid";

function render(ui: React.ReactElement) {
  const queryClient = createTestQueryClient();
  return rtlRender(
    <QueryClientProvider client={queryClient}>
      {ui}
    </QueryClientProvider>,
  );
}

function openContextMenuFor(appName: string) {
  const iconButton = screen.getByRole("button", { name: `Open ${appName}` });
  fireEvent.contextMenu(iconButton, { clientX: 120, clientY: 120 });
}

describe("AppGrid context menu", () => {
  beforeEach(() => {
    useStoreActionsMock.mockReset();
    useInstalledAppsMock.mockReset();
    useStoreCatalogMock.mockReset();
    useUnmanagedContainersMock.mockReset();
    useDesktopShortcutsMock.mockReset();
    useDesktopShortcutsMock.mockReturnValue({ data: [], isLoading: false, isError: false });
    removeShortcutMock.mockReset();
    removeShortcutMock.mockResolvedValue(undefined);
    saveShortcutMock.mockReset();
    useUnmanagedContainersMock.mockReturnValue({
      data: [],
      isLoading: false,
      isError: false,
    });

    useStoreActionsMock.mockReturnValue({
      operationsByApp: {},
      uninstallApp: vi.fn().mockResolvedValue(undefined),
      startApp: vi.fn().mockReturnValue(new Promise<never>(() => {})),
      stopApp: vi.fn().mockReturnValue(new Promise<never>(() => {})),
      restartApp: vi.fn().mockReturnValue(new Promise<never>(() => {})),
      checkAppUpdates: vi.fn().mockReturnValue(new Promise<never>(() => {})),
    });
    useInstalledAppsMock.mockReturnValue({
      data: [
        {
          id: "plex",
          name: "Plex",
          status: "running",
          webUiPort: 32400,
          containerName: "plex",
          updatedAt: "2026-02-24T00:00:00.000Z",
        },
      ],
      isLoading: false,
      isError: false,
    });
    useStoreCatalogMock.mockReturnValue({
      data: {
        apps: [
          {
            id: "plex",
            name: "Plex",
            description: "Plex media server",
            platform: "linux",
            categories: ["Media"],
            logoUrl: null,
            repositoryUrl: "https://example.com",
            stackFile: "Apps/plex/docker-compose.yml",
            status: "installed",
            webUiPort: 32400,
            updateAvailable: false,
            localDigest: null,
            remoteDigest: null,
          },
        ],
      },
      isLoading: false,
      isError: false,
    });
  });

  it("anchors the mobile actions dialog and restores focus after closing", async () => {
    render(<AppGrid mobile animationsEnabled={false} />);
    const opener = screen.getByRole("button", { name: "Actions for Plex", hidden: true });
    opener.focus();
    fireEvent.click(opener);

    const dialog = screen.getByRole("dialog", { name: "Plex" });
    expect(dialog.hasAttribute("data-mobile-app-menu")).toBe(true);
    expect(screen.getByRole("button", { name: "Open Dashboard" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it("opens dashboard with default url mapping", async () => {
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);

    render(<AppGrid animationsEnabled={false} />);

    openContextMenuFor("Plex");
    fireEvent.click(screen.getByRole("button", { name: "Open Dashboard" }));

    await waitFor(() => {
      expect(openSpy).toHaveBeenCalledWith(
        "http://localhost:32400",
        "_blank",
        "noopener,noreferrer",
      );
    });
  });

  it("prefers installed runtime port over catalog port for dashboard url", async () => {
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);

    useInstalledAppsMock.mockReturnValue({
      data: [
        {
          id: "plex",
          name: "Plex",
          status: "running",
          webUiPort: 32410,
          containerName: "plex",
          updatedAt: "2026-02-24T00:00:00.000Z",
        },
      ],
      isLoading: false,
      isError: false,
    });

    render(<AppGrid animationsEnabled={false} />);

    openContextMenuFor("Plex");
    fireEvent.click(screen.getByRole("button", { name: "Open Dashboard" }));

    await waitFor(() => {
      expect(openSpy).toHaveBeenCalledWith(
        "http://localhost:32410",
        "_blank",
        "noopener,noreferrer",
      );
    });
  });

  it("opens the operator-set link instead of the browser-derived one", async () => {
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);

    useInstalledAppsMock.mockReturnValue({
      data: [
        {
          id: "plex",
          name: "Plex",
          status: "running",
          webUiPort: 32400,
          webUiUrl: "https://plex.example.com",
          containerName: "plex",
          updatedAt: "2026-02-24T00:00:00.000Z",
        },
      ],
      isLoading: false,
      isError: false,
    });

    render(<AppGrid animationsEnabled={false} />);

    openContextMenuFor("Plex");
    fireEvent.click(screen.getByRole("button", { name: "Open Dashboard" }));

    await waitFor(() => {
      expect(openSpy).toHaveBeenCalledWith(
        "https://plex.example.com",
        "_blank",
        "noopener,noreferrer",
      );
    });
  });

  it("shows containers Homeio does not manage alongside its own apps", () => {
    useUnmanagedContainersMock.mockReturnValue({
      data: [
        {
          id: "abc123",
          name: "uilab-casa",
          image: "dockurr/casa:latest",
          state: "running",
          status: "Up 3 days",
          composeProject: null,
        },
      ],
      isLoading: false,
      isError: false,
    });

    render(<AppGrid animationsEnabled={false} />);

    expect(screen.getByRole("button", { name: "Open Plex" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open uilab-casa" })).toBeTruthy();
  });

  it("routes open dashboard through callback when provided", async () => {
    const onOpenDashboard = vi.fn();
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);

    render(
      <AppGrid
        animationsEnabled={false}
        onOpenDashboard={onOpenDashboard}
      />,
    );

    openContextMenuFor("Plex");
    fireEvent.click(screen.getByRole("button", { name: "Open Dashboard" }));

    await waitFor(() => {
      expect(onOpenDashboard).toHaveBeenCalledWith({
        appId: "plex",
        appName: "Plex",
        dashboardUrl: "http://localhost:32400",
        containerName: "plex",
      });
    });
    expect(openSpy).not.toHaveBeenCalled();
  });

  it("opens dashboard without backend lookup", async () => {
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    render(<AppGrid animationsEnabled={false} />);

    openContextMenuFor("Plex");
    fireEvent.click(screen.getByRole("button", { name: "Open Dashboard" }));

    await waitFor(() => {
      expect(openSpy).toHaveBeenCalledWith(
        "http://localhost:32400",
        "_blank",
        "noopener,noreferrer",
      );
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("routes logs, terminal, and settings actions through callbacks", async () => {
    const onViewLogs = vi.fn();
    const onOpenTerminal = vi.fn();
    const onOpenSettings = vi.fn();
    render(
      <AppGrid
        animationsEnabled={false}
        onViewLogs={onViewLogs}
        onOpenTerminal={onOpenTerminal}
        onOpenSettings={onOpenSettings}
      />,
    );

    openContextMenuFor("Plex");
    fireEvent.click(screen.getByRole("button", { name: "View Logs" }));
    await waitFor(() => {
      expect(onViewLogs).toHaveBeenCalledWith({
        appId: "plex",
        appName: "Plex",
        dashboardUrl: "http://localhost:32400",
        containerName: "plex",
      });
    });

    openContextMenuFor("Plex");
    fireEvent.click(screen.getByRole("button", { name: "Open in Terminal" }));
    await waitFor(() => {
      expect(onOpenTerminal).toHaveBeenCalledWith({
        appId: "plex",
        appName: "Plex",
        dashboardUrl: "http://localhost:32400",
        containerName: "plex",
      });
    });

    openContextMenuFor("Plex");
    fireEvent.click(screen.getByRole("button", { name: "App Settings" }));
    await waitFor(() => {
      expect(onOpenSettings).toHaveBeenCalledWith({
        appId: "plex",
        appName: "Plex",
        dashboardUrl: "http://localhost:32400",
        containerName: "plex",
      });
    });
  });

  it("does not route logs or terminal when container cannot be resolved", async () => {
    const onViewLogs = vi.fn();
    const onOpenTerminal = vi.fn();

    useInstalledAppsMock.mockReturnValue({
      data: [
        {
          id: "plex",
          name: "Plex",
          status: "running",
          webUiPort: 32400,
          containerName: null,
          updatedAt: "2026-02-24T00:00:00.000Z",
        },
      ],
      isLoading: false,
      isError: false,
    });

    render(
      <AppGrid
        animationsEnabled={false}
        onViewLogs={onViewLogs}
        onOpenTerminal={onOpenTerminal}
      />,
    );

    openContextMenuFor("Plex");
    fireEvent.click(screen.getByRole("button", { name: "View Logs" }));

    openContextMenuFor("Plex");
    fireEvent.click(screen.getByRole("button", { name: "Open in Terminal" }));
    expect(onViewLogs).not.toHaveBeenCalled();
    expect(onOpenTerminal).not.toHaveBeenCalled();
  });

  it("copies dashboard url with clipboard fallback", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    render(<AppGrid animationsEnabled={false} />);

    openContextMenuFor("Plex");
    fireEvent.click(screen.getByRole("button", { name: "Copy URL" }));

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith("http://localhost:32400");
    });
  });

  it("toggles stop/start container actions", () => {
    render(<AppGrid animationsEnabled={false} />);

    openContextMenuFor("Plex");
    fireEvent.click(screen.getByRole("button", { name: "Stop Container" }));

    openContextMenuFor("Plex");
    expect(screen.getByRole("button", { name: "Start Container" })).toBeTruthy();
  });

  it("renders updating state from persisted active operation after refresh", () => {
    useInstalledAppsMock.mockReturnValue({
      data: [
        {
          id: "plex",
          name: "Plex",
          status: "running",
          activeOperation: {
            id: "op-redeploy-1",
            action: "redeploy",
            status: "running",
            progressPercent: 45,
            currentStep: "compose-up",
            updatedAt: "2026-02-24T00:00:05.000Z",
          },
          webUiPort: 32400,
          containerName: "plex",
          updatedAt: "2026-02-24T00:00:00.000Z",
        },
      ],
      isLoading: false,
      isError: false,
    });

    render(<AppGrid animationsEnabled={false} />);

    expect(
      screen.getByRole("button", { name: "Open Plex" }).getAttribute("data-app-status"),
    ).toBe("updating");
  });

  it("renders paused state for paused containers", () => {
    useInstalledAppsMock.mockReturnValue({
      data: [
        {
          id: "plex",
          name: "Plex",
          status: "paused",
          webUiPort: 32400,
          containerName: "plex",
          updatedAt: "2026-02-24T00:00:00.000Z",
        },
      ],
      isLoading: false,
      isError: false,
    });

    render(<AppGrid animationsEnabled={false} />);

    expect(
      screen.getByRole("button", { name: "Open Plex" }).getAttribute("data-app-status"),
    ).toBe("paused");
  });

  it("shows a global action banner for active operations", () => {
    useInstalledAppsMock.mockReturnValue({
      data: [
        {
          id: "plex",
          name: "Plex",
          status: "running",
          activeOperation: {
            id: "op-redeploy-1",
            action: "redeploy",
            status: "running",
            progressPercent: 45,
            currentStep: "compose-up",
            updatedAt: "2026-02-24T00:00:05.000Z",
          },
          webUiPort: 32400,
          containerName: "plex",
          updatedAt: "2026-02-24T00:00:00.000Z",
        },
      ],
      isLoading: false,
      isError: false,
    });

    render(<AppGrid animationsEnabled={false} />);

    expect(screen.getByRole("status").textContent).toContain("Redeploying Plex");
    expect(screen.getByText("45%")).toBeTruthy();
  });

  it("shows the app loading status screen while apps are loading", () => {
    useInstalledAppsMock.mockReturnValue({
      data: undefined,
      isLoading: true,
      isError: false,
    });
    useStoreCatalogMock.mockReturnValue({
      data: undefined,
      isLoading: true,
      isError: false,
    });

    render(<AppGrid animationsEnabled={false} />);

    expect(screen.getByText("Syncing containers")).toBeTruthy();
  });

  it("renders no empty-state copy when no apps are installed", () => {
    useInstalledAppsMock.mockReturnValue({
      data: [],
      isLoading: false,
      isError: false,
    });
    useStoreCatalogMock.mockReturnValue({
      data: {
        apps: [],
      },
      isLoading: false,
      isError: false,
    });

    render(<AppGrid animationsEnabled={false} />);

    expect(screen.queryByText("No apps found.")).toBeNull();
    expect(
      screen.queryByText("Install an app from the App Store to see it here."),
    ).toBeNull();
  });

  it("opens uninstall dialog and triggers backend uninstall from remove action", async () => {
    const uninstallApp = vi.fn().mockResolvedValue(undefined);
    useStoreActionsMock.mockReturnValue({
      operationsByApp: {},
      uninstallApp,
    });

    render(<AppGrid animationsEnabled={false} />);

    expect(screen.getByRole("button", { name: "Open Plex" })).toBeTruthy();
    openContextMenuFor("Plex");
    fireEvent.click(screen.getByRole("button", { name: "Remove App" }));

    expect(
      screen.getByText((_, element) => element?.textContent === "Uninstall Plex?"),
    ).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Uninstall" }).at(-1)!);

    await waitFor(() => {
      expect(uninstallApp).toHaveBeenCalledWith({
        appId: "plex",
        removeVolumes: false,
      });
    });
  });

  it("keeps restart and update actions available after check-updates request", async () => {
    const checkAppUpdates = vi.fn().mockResolvedValue({
      appId: "plex",
      operationId: "op-1",
      action: "check-updates",
    });
    useStoreActionsMock.mockReturnValue({
      operationsByApp: {},
      uninstallApp: vi.fn().mockResolvedValue(undefined),
      checkAppUpdates,
      restartApp: vi.fn().mockResolvedValue({
        appId: "plex",
        operationId: "op-2",
        action: "restart",
      }),
      startApp: vi.fn(),
      stopApp: vi.fn(),
    });

    render(<AppGrid animationsEnabled={false} />);

    openContextMenuFor("Plex");
    fireEvent.click(screen.getByRole("button", { name: "Check Updates" }));
    await waitFor(() => {
      expect(checkAppUpdates).toHaveBeenCalledWith("plex");
    });

    openContextMenuFor("Plex");
    const restartButton = screen.getByRole("button", { name: "Restart Container" });
    const updatesButton = screen.getByRole("button", { name: "Check Updates" });
    expect((restartButton as HTMLButtonElement).disabled).toBe(false);
    expect((updatesButton as HTMLButtonElement).disabled).toBe(false);
  });

  it("clears optimistic status and shows error when start/stop fails", async () => {
    const startApp = vi.fn().mockRejectedValue(new Error("Docker unavailable"));
    useStoreActionsMock.mockReturnValue({
      operationsByApp: {},
      uninstallApp: vi.fn().mockResolvedValue(undefined),
      startApp,
      stopApp: vi.fn().mockReturnValue(new Promise<never>(() => {})),
      restartApp: vi.fn().mockReturnValue(new Promise<never>(() => {})),
      checkAppUpdates: vi.fn().mockReturnValue(new Promise<never>(() => {})),
    });

    useInstalledAppsMock.mockReturnValue({
      data: [
        {
          id: "plex",
          name: "Plex",
          status: "stopped",
          webUiPort: 32400,
          containerName: "plex",
          updatedAt: "2026-02-24T00:00:00.000Z",
        },
      ],
      isLoading: false,
      isError: false,
    });

    render(<AppGrid animationsEnabled={false} />);

    openContextMenuFor("Plex");
    fireEvent.click(screen.getByRole("button", { name: "Start Container" }));

    await waitFor(() => {
      expect(screen.getByText("Docker unavailable")).toBeTruthy();
    });

    // Status should be cleared back to original (stopped), not stuck as "running"
    expect(
      screen.getByRole("button", { name: "Open Plex" }).getAttribute("data-app-status"),
    ).toBe("stopped");
  });

  it("does not open the home page when dashboard url cannot be resolved", async () => {
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);

    useInstalledAppsMock.mockReturnValue({
      data: [
        {
          id: "unknown-app",
          name: "Unknown App",
          status: "running",
          webUiPort: null,
          updatedAt: "2026-02-24T00:00:00.000Z",
        },
      ],
      isLoading: false,
      isError: false,
    });
    useStoreCatalogMock.mockReturnValue({
      data: {
        apps: [
          {
            id: "unknown-app",
            name: "Unknown App",
            description: "No known dashboard",
            platform: "linux",
            categories: ["Misc"],
            logoUrl: null,
            repositoryUrl: "https://example.com",
            stackFile: "Apps/unknown-app/docker-compose.yml",
            status: "installed",
            webUiPort: null,
            updateAvailable: false,
            localDigest: null,
            remoteDigest: null,
          },
        ],
      },
      isLoading: false,
      isError: false,
    });

    render(<AppGrid animationsEnabled={false} />);

    openContextMenuFor("Unknown App");
    const openButton = screen.getByRole("button", { name: "Open Dashboard" });
    expect((openButton as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(openButton);

    expect(openSpy).not.toHaveBeenCalled();
  });

  describe("desktop shortcuts", () => {
    const routerShortcut = {
      id: "0b6f1c2e-0000-4000-8000-000000000001",
      name: "Router",
      url: "http://192.168.1.1",
      port: null,
      iconUrl: null,
      createdAt: "2026-12-09T00:00:00.000Z",
    };
    const haShortcut = {
      id: "0b6f1c2e-0000-4000-8000-000000000002",
      name: "Home Assistant",
      url: null,
      port: 8123,
      iconUrl: null,
      createdAt: "2026-12-09T00:00:01.000Z",
    };

    beforeEach(() => {
      useDesktopShortcutsMock.mockReturnValue({
        data: [routerShortcut, haShortcut],
        isLoading: false,
        isError: false,
      });
    });

    it("opens a URL shortcut and a port shortcut on the current host", async () => {
      const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
      render(<AppGrid animationsEnabled={false} />);

      fireEvent.click(screen.getByRole("button", { name: "Open Router" }));
      fireEvent.click(screen.getByRole("button", { name: "Open Home Assistant" }));

      await waitFor(() => {
        expect(openSpy).toHaveBeenCalledWith("http://192.168.1.1", "_blank", "noopener,noreferrer");
        expect(openSpy).toHaveBeenCalledWith("http://localhost:8123", "_blank", "noopener,noreferrer");
      });
    });

    it("shows only link actions in a shortcut's menu", () => {
      render(<AppGrid animationsEnabled={false} />);
      openContextMenuFor("Router");

      expect(screen.getByRole("button", { name: "Edit Shortcut" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Remove Shortcut" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Stop Container" })).toBeNull();
      expect(screen.queryByRole("button", { name: "View Logs" })).toBeNull();
    });

    it("removes a shortcut without the uninstall dialog", async () => {
      render(<AppGrid animationsEnabled={false} />);
      openContextMenuFor("Router");
      fireEvent.click(screen.getByRole("button", { name: "Remove Shortcut" }));

      await waitFor(() => {
        expect(removeShortcutMock).toHaveBeenCalledWith(routerShortcut.id);
      });
      expect(screen.queryByText(/Uninstall/)).toBeNull();
    });

    it("adds a shortcut from the Add Shortcut tile", async () => {
      saveShortcutMock.mockResolvedValue({ ...routerShortcut, id: "new", name: "NAS" });
      render(<AppGrid animationsEnabled={false} />);

      fireEvent.click(screen.getByRole("button", { name: "Add Shortcut" }));
      fireEvent.change(screen.getByLabelText("Name"), { target: { value: "NAS" } });
      fireEvent.change(screen.getByLabelText("URL"), { target: { value: "http://nas.local:5000" } });
      fireEvent.click(screen.getByRole("button", { name: "Add" }));

      await waitFor(() => {
        expect(saveShortcutMock).toHaveBeenCalledWith(
          expect.objectContaining({ name: "NAS", url: "http://nas.local:5000", port: null }),
        );
      });
    });

    it("moves between URL and port with the arrow keys", () => {
      render(<AppGrid animationsEnabled={false} />);

      fireEvent.click(screen.getByRole("button", { name: "Add Shortcut" }));
      const urlRadio = screen.getByRole("radio", { name: "A URL" });
      const portRadio = screen.getByRole("radio", { name: "A port on this server" });
      expect(urlRadio.getAttribute("tabindex")).toBe("0");
      expect(portRadio.getAttribute("tabindex")).toBe("-1");

      fireEvent.keyDown(urlRadio, { key: "ArrowRight" });
      expect(portRadio.getAttribute("aria-checked")).toBe("true");
      expect(document.activeElement).toBe(portRadio);
      expect(screen.getByLabelText("Port")).toBeTruthy();

      fireEvent.keyDown(portRadio, { key: "ArrowLeft" });
      expect(urlRadio.getAttribute("aria-checked")).toBe("true");
      expect(document.activeElement).toBe(urlRadio);
    });

    it("says when shortcuts could not be loaded and retries", () => {
      const refetch = vi.fn();
      useDesktopShortcutsMock.mockReturnValue({ data: undefined, isLoading: false, isError: true, isFetching: false, refetch });
      render(<AppGrid animationsEnabled={false} />);

      expect(screen.getByRole("alert").textContent).toContain("Shortcuts could not be loaded.");
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      expect(refetch).toHaveBeenCalled();
    });

    it("does not let an earlier save close a dialog opened since", async () => {
      let finishSave: (value: unknown) => void = () => {};
      saveShortcutMock.mockImplementationOnce(() => new Promise((resolve) => { finishSave = resolve; }));
      render(<AppGrid animationsEnabled={false} />);

      fireEvent.click(screen.getByRole("button", { name: "Add Shortcut" }));
      fireEvent.change(screen.getByLabelText("Name"), { target: { value: "NAS" } });
      fireEvent.change(screen.getByLabelText("URL"), { target: { value: "http://nas.local:5000" } });
      fireEvent.click(screen.getByRole("button", { name: "Add" }));
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

      fireEvent.click(screen.getByRole("button", { name: "Add Shortcut" }));
      fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Printer" } });
      finishSave({ ...routerShortcut, id: "new", name: "NAS" });
      await waitFor(() => expect(saveShortcutMock).toHaveBeenCalledTimes(1));
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(screen.getByRole("dialog")).toBeTruthy();
      expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Printer");
    });

    it("does not save a shortcut without a target", async () => {
      render(<AppGrid animationsEnabled={false} />);

      fireEvent.click(screen.getByRole("button", { name: "Add Shortcut" }));
      fireEvent.change(screen.getByLabelText("Name"), { target: { value: "NAS" } });
      fireEvent.click(screen.getByRole("button", { name: "Add" }));

      expect(await screen.findByText("Give either a URL or a port")).toBeTruthy();
      expect(saveShortcutMock).not.toHaveBeenCalled();
    });

    it("offers Add Shortcut on an empty desktop", () => {
      useDesktopShortcutsMock.mockReturnValue({ data: [], isLoading: false, isError: false });
      useInstalledAppsMock.mockReturnValue({ data: [], isLoading: false, isError: false });
      useStoreCatalogMock.mockReturnValue({ data: { apps: [] }, isLoading: false, isError: false });

      render(<AppGrid animationsEnabled={false} />);
      expect(screen.getByRole("button", { name: "Add Shortcut" })).toBeTruthy();
    });

    it("offers Add Shortcut on an empty phone launcher", () => {
      useDesktopShortcutsMock.mockReturnValue({ data: [], isLoading: false, isError: false });
      useInstalledAppsMock.mockReturnValue({ data: [], isLoading: false, isError: false });
      useStoreCatalogMock.mockReturnValue({ data: { apps: [] }, isLoading: false, isError: false });

      render(<AppGrid animationsEnabled={false} mobile />);
      expect(screen.getByRole("button", { name: "Add Shortcut" })).toBeTruthy();
    });

    it("edits a port shortcut with its values filled in", () => {
      render(<AppGrid animationsEnabled={false} />);
      openContextMenuFor("Home Assistant");
      fireEvent.click(screen.getByRole("button", { name: "Edit Shortcut" }));

      expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Home Assistant");
      expect((screen.getByLabelText("Port") as HTMLInputElement).value).toBe("8123");
    });
  });
});
