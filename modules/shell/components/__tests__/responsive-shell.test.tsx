/* @vitest-environment jsdom */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DesktopShell } from "@/modules/shell/components/desktop-shell";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/hooks/useCurrentUser", () => ({ useCurrentUser: () => ({ data: { username: "test" }, isLoading: false, isError: false }), CurrentUserError: class extends Error {} }));
vi.mock("@/modules/shell/hooks/useDesktopAppearance", () => ({ useDesktopAppearance: () => ({ appearance: { animationsEnabled: false, wallpaper: "", dockPosition: "bottom" }, isAppearanceLoaded: true, updateAppearance: vi.fn(), wallpapers: [], accentColors: [], appIconSize: "medium" }) }));
vi.mock("@/modules/shell/hooks/useRebootRecovery", () => ({ useRebootRecovery: () => ({ isHydrated: true, isActive: false }) }));
vi.mock("@/modules/shell/hooks/useServerConnection", () => ({ useServerConnection: () => ({ phase: "online" }) }));
vi.mock("@/modules/apps/hooks/StoreActionsContext", () => ({ StoreActionsProvider: ({ children }: { children: React.ReactNode }) => children, useSharedStoreActions: () => ({}) }));
vi.mock("@/modules/apps/components/app-grid", () => ({ AppGrid: () => <div>Installed apps</div> }));
vi.mock("@/modules/settings/components/settings", () => ({ SettingsPanel: ({ onOpenDiskManager, mobileIndexHeader, mobileIndexFooter }: { onOpenDiskManager: () => void; mobileIndexHeader?: React.ReactNode; mobileIndexFooter?: React.ReactNode }) => <>{mobileIndexHeader}<input aria-label="Settings draft" /><button onClick={onOpenDiskManager}>Open disks</button>{mobileIndexFooter}</> }));
vi.mock("@/modules/system/hooks/useSystemMetrics", () => ({ useSystemMetrics: () => ({ data: { hostname: "nas", uptimeSeconds: 90_000, cpu: { normalizedPercent: 12 }, memory: { usedPercent: 40 }, temperature: { mainCelsius: 41 } } }) }));
vi.mock("@/modules/system/hooks/useNotifications", () => ({ useNotifications: () => ({ unreadCount: 2, notifications: [] }), useNotificationList: () => [] }));
vi.mock("@/modules/apps/hooks/useInstalledApps", () => ({ useInstalledApps: () => ({ data: [] }) }));
vi.mock("@/modules/files/components/file-manager", () => ({ FileManager: () => <input aria-label="File draft" /> }));
vi.mock("@/modules/apps/components/app-store", () => ({ AppStore: () => <div>Store content</div> }));
vi.mock("@/modules/system/components/monitor", () => ({ Monitor: () => null }));
vi.mock("@/modules/system/components/disk-manager", () => ({ DiskManager: () => <div>Disk content</div> }));
vi.mock("@/modules/system/components/status-bar", () => ({ StatusBar: () => <div>Desktop status</div> }));
vi.mock("@/modules/system/components/system-widgets", () => ({ SystemWidgets: () => <div>Desktop widgets</div> }));
vi.mock("@/modules/system/components/update-reminder", () => ({ UpdateReminder: () => null }));
vi.mock("@/modules/apps/components/app-logs-dialog", () => ({ AppLogsDialog: () => null }));
vi.mock("@/modules/shell/components/dock", () => ({ Dock: ({ onItemClick }: { onItemClick: (id: string) => void }) => <button onClick={() => onItemClick("settings")}>Desktop settings</button> }));

let mobile = true;
let tablet = false;
let notifyMediaChange = () => {};
beforeEach(() => {
  window.localStorage.clear();
  tablet = false;
  vi.stubGlobal("matchMedia", vi.fn((query: string) => ({
    matches: query.includes("height >=") ? tablet : mobile,
    addEventListener: (_event: string, listener: () => void) => { notifyMediaChange = listener; },
    removeEventListener: vi.fn(),
  })));
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("responsive shell", () => {
  const dock = () => within(screen.getByRole("navigation", { name: "Dock" }));

  it("shows a springboard Home and returns through nested screens to it", () => {
    mobile = true;
    render(<DesktopShell />);
    expect(screen.getByText("Installed apps")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Notifications, 2 unread" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^nas online/ })).toBeTruthy();
    expect(screen.queryByText("Desktop widgets")).toBeNull();
    fireEvent.click(dock().getByRole("button", { name: "Settings" }));
    expect(screen.queryByText("Installed apps")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Dock" })).toBeNull();
    // A tool opened from the Dock has a large title and no Back button.
    expect(screen.getByRole("heading", { name: "Settings" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Go back" })).toBeNull();
    const draft = screen.getByRole("textbox", { name: "Settings draft" }) as HTMLInputElement;
    fireEvent.change(draft, { target: { value: "unsaved" } });
    fireEvent.click(screen.getByRole("button", { name: "Open disks" }));
    expect(screen.getByText("Disk content")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Open disks" })).toBeNull();
    expect(draft.closest('[aria-label="Settings"]')?.getAttribute("inert")).not.toBeNull();
    expect(draft.closest('[aria-label="Settings"]')?.getAttribute("style")).toContain("display: none");
    act(() => { mobile = false; notifyMediaChange(); });
    expect(screen.getByRole("textbox", { name: "Settings draft" })).toBe(draft);
    act(() => { mobile = true; notifyMediaChange(); });
    expect(screen.queryByRole("button", { name: "Open disks" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Go back" }));
    expect(screen.getByRole("button", { name: "Open disks" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Settings draft" })).toBe(draft);
    expect(draft.value).toBe("unsaved");
    expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    expect(screen.getByText("Installed apps")).toBeTruthy();
    // Settings stays open behind Home, so the Dock marks it.
    expect(dock().getByRole("button", { name: "Settings, open" })).toBeTruthy();
  });

  it("opens Monitor as a root screen from the server widget", () => {
    mobile = true;
    render(<DesktopShell />);
    fireEvent.click(screen.getByRole("button", { name: /^nas online/ }));
    expect(screen.getByRole("heading", { name: "Monitor" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Go back" })).toBeNull();
  });

  it("adds a notifications widget on a tablet", () => {
    mobile = true;
    tablet = true;
    render(<DesktopShell />);
    fireEvent.click(screen.getByRole("button", { name: "Notifications. Open all" }));
    expect(screen.getByRole("heading", { name: "Notifications" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Go back" })).toBeNull();
  });

  it("switches tools from the Dock without losing state", () => {
    mobile = true;
    render(<DesktopShell />);
    fireEvent.click(dock().getByRole("button", { name: "Files" }));
    const draft = screen.getByRole("textbox", { name: "File draft" }) as HTMLInputElement;
    fireEvent.change(draft, { target: { value: "kept" } });
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    fireEvent.click(dock().getByRole("button", { name: "Store" }));
    expect(screen.getByText("Store content")).toBeTruthy();
    expect(draft.closest('[aria-label="Files"]')?.getAttribute("inert")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    fireEvent.click(dock().getByRole("button", { name: "Files, open" }));
    expect(screen.getByRole("textbox", { name: "File draft" })).toBe(draft);
    expect(draft.value).toBe("kept");
    expect(screen.queryByRole("button", { name: "Go back" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    expect(screen.getByText("Installed apps")).toBeTruthy();
    expect(screen.queryByText("Store content")).toBeTruthy(); // mounted, hidden
  });

  it("preserves desktop launcher, dock and window controls", () => {
    mobile = false;
    render(<DesktopShell />);
    expect(screen.getByText("Desktop widgets")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Desktop settings" }));
    expect(screen.getByText("Installed apps")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Minimize window" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Go back" })).toBeNull();
  });
});
