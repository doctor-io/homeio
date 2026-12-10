/* @vitest-environment jsdom */

import { fireEvent, render as renderComponent, screen, waitFor, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ACCENT_COLORS, DEFAULT_APPEARANCE_SETTINGS, WALLPAPER_OPTIONS } from "@/lib/desktop/appearance";
import type { SystemBackupSummary } from "@/lib/shared/contracts/system";
import { createTestQueryClient, createWrapper } from "@/test/query-client-wrapper";

const mockUseSettingsBackend = vi.fn();
const setNotificationPreferences = vi.fn();
const setAutoCheckUpdates = vi.fn();

vi.mock("@/modules/settings/hooks/useSettingsBackend", () => ({
  useSettingsBackend: () => mockUseSettingsBackend(),
}));

vi.mock("@/hooks/useDesktopPreferences", () => ({
  useDesktopPreferences: () => ({
    preferences: { language: "en-US", autoCheckUpdates: false, notifications: {} },
    isHydrated: true,
    notificationPreferences: {
      systemAlertsEnabled: true,
      updateNotificationsEnabled: true,
      backupReportsEnabled: false,
      securityEventsEnabled: true,
      cpuAlertThresholdPercent: 90,
      memoryAlertThresholdPercent: 90,
      diskAlertThresholdPercent: 85,
      temperatureAlertThresholdCelsius: 80,
    },
    setNotificationPreferences,
    setAutoCheckUpdates,
  }),
}));

vi.mock("@/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ data: { username: "ahmed", twoFactor: { enabled: false, enrolledAt: null } } }),
}));

vi.mock("@/modules/apps/hooks/StoreActionsContext", () => ({
  useSharedStoreActions: () => ({ updateApp: vi.fn(), operationsByApp: {} }),
}));

const inertMutation = () => ({ mutateAsync: vi.fn(), mutate: vi.fn(), reset: vi.fn(), isPending: false, error: null });

vi.mock("@/modules/settings/hooks/useTwoFactor", () => ({
  TwoFactorApiError: class TwoFactorApiError extends Error {},
  useStartTwoFactorSetup: () => inertMutation(),
  useVerifyTwoFactor: () => inertMutation(),
  useDisableTwoFactor: () => inertMutation(),
}));

import { SettingsPanel } from "@/modules/settings/components/settings";
import { backupNights } from "@/modules/settings/components/sections/backup-section";
import { describeCron } from "@/modules/settings/components/sections/tasks-section";
import { browserName } from "@/modules/settings/components/sections/users-section";
import { SETTINGS_SECTIONS, formatDuration, matchesSettingsSearch } from "@/modules/settings/components/settings-model";

function render(ui: ReactElement) {
  return renderComponent(ui, { wrapper: createWrapper(createTestQueryClient()) });
}

function createBackendMock() {
  return {
    general: {
      hostname: "home-node",
      platform: "linux",
      kernel: "v22.17.0",
      architecture: "--",
      uptime: "1 day, 2 hours",
      appVersion: "--",
      username: "ahmed",
      cpuSummary: "30% load",
      memorySummary: "2.0 GB / 8.0 GB",
      temperatureSummary: "44.5 C",
      processUptime: "2 hours",
      twoFactor: { enabled: false, enrolledAt: null },
      isDemoMode: false,
      isLoading: false,
      unavailable: false,
      warning: null,
    },
    network: {
      connected: true,
      iface: "wlan0",
      ipv4: "192.168.1.20",
      ssid: "HomeNet",
      signalPercent: "78%",
      wifiCount: 2,
      topSsids: ["HomeNet", "GuestNet"],
      isLoading: false,
      unavailable: false,
      warning: null,
    },
    storage: {
      mountPath: "/DATA",
      totalBytes: 4 * 1024 * 1024 * 1024 * 1024,
      usedBytes: 1800 * 1024 * 1024 * 1024,
      availableBytes: 2200 * 1024 * 1024 * 1024,
      usedPercent: 45,
      summary: "1800.00 GB / 4096.00 GB",
      shares: [
        {
          id: "local-1",
          name: "Media",
          path: "/Shared/Media",
          source: "/Media",
          protocol: "SMB usershare",
          status: "Mounted",
        },
      ],
      localShareCount: 1,
      networkShareCount: 0,
      isLoading: false,
      unavailable: false,
      warning: null,
    },
    docker: {
      containers: [],
      total: 1,
      running: 1,
      images: "--",
      engineVersion: "--",
      composeVersion: "--",
      storageDriver: "--",
      cgroupDriver: "--",
      isLoading: false,
      unavailable: false,
      warning: null,
      pruneImages: {
        isPending: false,
        error: null,
      },
      pruneVolumes: {
        isPending: false,
        error: null,
      },
    },
    security: {
      firewall: {
        enabled: true,
        incomingPolicy: "deny" as const,
        outgoingPolicy: "allow" as const,
        policyOptions: ["allow", "deny", "reject"] as const,
      },
      fail2ban: {
        enabled: true,
        maxRetries: 5,
        banDuration: 3600,
        maxRetriesBounds: {
          min: 1,
          max: 20,
        },
        banDurationBounds: {
          min: 60,
          max: 2592000,
        },
      },
      isLoading: false,
      isSaving: false,
      unavailable: false,
      error: null,
    },
    backup: {
      settings: {
        enabled: false,
        frequency: "weekly" as const,
        dayOfWeek: "sunday" as const,
        time: "03:00",
        retentionCount: 7,
        isLoading: false,
        isSaving: false,
        error: null,
      },
      backups: [
        {
          id: "backup-1",
          createdAt: "2026-03-08T09:00:00.000Z",
          sizeBytes: 1024,
          appVersion: "0.1.72",
          hostname: "home-node",
          backupPath: "/DATA/Backups/homeio/backup-1.tar.gz",
          dbDumpIncluded: true,
          dataRootIncluded: true,
          stacksRootIncluded: true,
          status: "completed" as const,
        },
      ],
      backupRoot: "/DATA/Backups/homeio",
      availability: { runNow: { available: true }, restore: { available: true } },
      isLoading: false,
      runNow: {
        isPending: false,
        error: null,
      },
      restore: {
        isPending: false,
        error: null,
      },
    },
    updates: {
      currentVersion: "0.1.74",
      latestVersion: "0.1.75",
      updateAvailable: true,
      checkedAt: "2026-03-08T10:00:00.000Z",
      canSelfUpdate: true,
      isRecoveryActive: false,
      isLoading: false,
      unavailable: false,
      warning: null,
      isChecking: false,
      isApplying: false,
      checkError: null,
      applyError: null,
    },
    power: {
      restart: {
        available: true,
        isPending: false,
        error: null,
      },
      reboot: {
        available: true,
        isPending: false,
        error: null,
      },
      shutdown: {
        available: true,
        isPending: false,
        error: null,
      },
      factoryReset: {
        available: true,
        isPending: false,
        error: null,
      },
      scheduledReboot: {
        available: true,
        enabled: false,
        frequency: "weekly" as const,
        dayOfWeek: "sunday" as const,
        time: "03:00",
        isLoading: false,
        isPending: false,
        error: null,
      },
    },
    generalPreferences: {
      hostname: "home-node",
      timezone: "Europe/Paris",
      timezoneOptions: ["UTC", "Europe/Paris", "Europe/Berlin"],
      isLoading: false,
      isSaving: false,
      error: null,
    },
    capabilities: {
      general: {
        hostname: { disabled: false, disabledReason: undefined },
        timezone: { disabled: false, disabledReason: undefined },
        language: { disabled: false, disabledReason: undefined },
      },
      network: {
        gateway: { disabled: true, disabledReason: "Not available yet: backend endpoint not implemented" },
        dnsPrimary: { disabled: true, disabledReason: "Not available yet: backend endpoint not implemented" },
        dnsSecondary: { disabled: true, disabledReason: "Not available yet: backend endpoint not implemented" },
        domain: { disabled: true, disabledReason: "Not available yet: backend endpoint not implemented" },
        dhcp: { disabled: true, disabledReason: "Not available yet: backend endpoint not implemented" },
        ipv6: { disabled: true, disabledReason: "Not available yet: backend endpoint not implemented" },
        wol: { disabled: true, disabledReason: "Not available yet: backend endpoint not implemented" },
        mtu: { disabled: true, disabledReason: "Not available yet: backend endpoint not implemented" },
        addRule: { disabled: true, disabledReason: "Not available yet: backend endpoint not implemented" },
      },
      docker: {
        lifecycle: { disabled: true, disabledReason: "Not available yet: backend endpoint not implemented" },
        autoRestart: { disabled: true, disabledReason: "Not available yet: backend endpoint not implemented" },
        logRotation: { disabled: true, disabledReason: "Not available yet: backend endpoint not implemented" },
        defaultNetwork: { disabled: true, disabledReason: "Not available yet: backend endpoint not implemented" },
        pruneImages: { disabled: false, disabledReason: undefined },
        pruneVolumes: { disabled: false, disabledReason: undefined },
      },
      security: {
        firewall: { disabled: false, disabledReason: undefined },
        fail2ban: { disabled: false, disabledReason: undefined },
      },
      backup: {
        schedule: { disabled: false, disabledReason: undefined },
        runNow: { disabled: false, disabledReason: undefined },
        restore: { disabled: false, disabledReason: undefined },
      },
      updates: {
        updateHomeio: { disabled: false, disabledReason: undefined },
        autoCheck: { disabled: false, disabledReason: undefined },
        checkForUpdates: { disabled: false, disabledReason: undefined },
      },
      unsupportedSectionReason: "Not available yet: backend endpoint not implemented",
      saveBySection: {
        general: true,
        network: false,
        storage: false,
        docker: false,
        users: false,
        security: true,
        notifications: true,
        backup: true,
        updates: false,
        power: true,
      },
      saveDisabledReason: "Not available in this pass: no save endpoint",
    },
    actions: {
      checkForUpdates: vi.fn().mockResolvedValue(undefined),
      applySystemUpdate: vi.fn().mockResolvedValue(undefined),
      saveGeneralPreferences: vi.fn().mockResolvedValue(undefined),
      saveSecuritySettings: vi.fn().mockResolvedValue(undefined),
      saveBackupSettings: vi.fn().mockResolvedValue(undefined),
      runBackupNow: vi.fn().mockResolvedValue(undefined),
      restoreBackup: vi.fn().mockResolvedValue(undefined),
      rebootNow: vi.fn().mockResolvedValue(undefined),
      restartHomeio: vi.fn().mockResolvedValue(undefined),
      shutdownNow: vi.fn().mockResolvedValue(undefined),
      saveScheduledReboot: vi.fn().mockResolvedValue(undefined),
      pruneDockerImages: vi.fn().mockResolvedValue(undefined),
      pruneDockerVolumes: vi.fn().mockResolvedValue(undefined),
      factoryReset: vi.fn().mockResolvedValue(undefined),
    },
  };
}


const onAppearanceChange = vi.fn();

function renderSettings(section?: string) {
  return render(
    <SettingsPanel
      appearance={DEFAULT_APPEARANCE_SETTINGS}
      wallpaperOptions={WALLPAPER_OPTIONS.slice(0, 3)}
      accentOptions={ACCENT_COLORS}
      onAppearanceChange={onAppearanceChange}
      selectedSection={section}
    />,
  );
}

function navLabels() {
  return within(screen.getByRole("navigation", { name: "Settings" }))
    .getAllByRole("button")
    .filter((button) => button.getAttribute("aria-label") !== "Clear the search")
    .map((button) => button.textContent);
}

describe("SettingsPanel", () => {
  let backend: ReturnType<typeof createBackendMock>;

  beforeEach(() => {
    vi.clearAllMocks();
    backend = createBackendMock();
    mockUseSettingsBackend.mockReturnValue(backend);
    // Every other request the sections make finds nothing; they show their empty states.
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "not here" }), { status: 404 })));
  });

  it("lists the fourteen sections in the canvas order and opens on General", () => {
    renderSettings();
    expect(navLabels()).toEqual(SETTINGS_SECTIONS.map((section) => section.label));
    expect(screen.getByRole("heading", { level: 1, name: "General" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "home-node" })).toBeTruthy();
  });

  it("finds a section by what it holds, and Enter opens it", () => {
    renderSettings();
    const search = screen.getByRole("searchbox", { name: "Search settings" });
    fireEvent.change(search, { target: { value: "fail2ban" } });
    expect(navLabels()).toEqual(["Security"]);
    fireEvent.keyDown(search, { key: "Enter" });
    expect(screen.getByRole("heading", { level: 1, name: "Security" })).toBeTruthy();
  });

  it("renames the server with a cleaned-up name", async () => {
    renderSettings();
    fireEvent.click(screen.getAllByRole("button", { name: "Rename" })[0]);
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "  Living-Room " } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
    await waitFor(() =>
      expect(backend.actions.saveGeneralPreferences).toHaveBeenCalledWith({ hostname: "living-room", timezone: "Europe/Paris" }),
    );
  });

  it("opens the section another window asks for, with its action in the title row", () => {
    renderSettings("backup");
    expect(screen.getByRole("heading", { level: 1, name: "Backup and restore" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back up now" }));
    expect(backend.actions.runBackupNow).toHaveBeenCalled();
  });

  it("restores a backup from this server or a USB disk, only after asking", async () => {
    const backups = (source: string) => [{ id: `${source}-1`, createdAt: "2026-11-20T03:00:00.000Z", sizeBytes: 1024, status: "completed", appVersion: "2.0.0" }];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        String(url).includes("/backups/sources")
          ? new Response(JSON.stringify({ data: { availability: { available: true, reason: null }, server: backups("server"), usb: [{ driveId: "sdb1", name: "SanDisk", backups: backups("usb") }] } }))
          : new Response(JSON.stringify({ error: "not here" }), { status: 404 }),
      ),
    );
    renderSettings("backup");
    fireEvent.click(screen.getByRole("button", { name: "Restore…" }));
    const picker = await screen.findByRole("dialog", { name: "Restore a backup" });
    await within(picker).findByText("On SanDisk");
    fireEvent.click(within(picker).getAllByRole("button", { name: "Restore" })[1]);
    const confirm = await screen.findByRole("alertdialog");
    expect(backend.actions.restoreBackup).not.toHaveBeenCalled();
    fireEvent.click(within(confirm).getByRole("button", { name: "Restore" }));
    expect(backend.actions.restoreBackup).toHaveBeenCalledWith({ source: "usb", driveId: "sdb1", backupId: "usb-1" });
  });

  it("saves intrusion prevention in minutes as seconds", async () => {
    renderSettings("security");
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const dialog = await screen.findByRole("dialog");
    const [retries, minutes] = within(dialog).getAllByRole("spinbutton");
    fireEvent.change(retries, { target: { value: "3" } });
    fireEvent.change(minutes, { target: { value: "30" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(backend.actions.saveSecuritySettings).toHaveBeenCalledWith(
        expect.objectContaining({ fail2banMaxRetries: 3, fail2banBanDurationSeconds: 1800, firewallEnabled: true }),
      ),
    );
  });

  it("erases Homeio only once the word is typed", async () => {
    renderSettings("power");
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    const dialog = await screen.findByRole("alertdialog");
    const erase = within(dialog).getByRole("button", { name: "Erase" }) as HTMLButtonElement;
    expect(erase.disabled).toBe(true);
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "erase" } });
    expect(erase.disabled).toBe(false);
    fireEvent.click(erase);
    expect(backend.actions.factoryReset).toHaveBeenCalled();
  });

  it("asks before removing unused volumes", async () => {
    backend.docker.engineVersion = "27.3.1";
    renderSettings("docker");
    fireEvent.click(screen.getByRole("button", { name: /Unused volumes/ }));
    const dialog = await screen.findByRole("alertdialog");
    expect(backend.actions.pruneDockerVolumes).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(backend.actions.pruneDockerVolumes).toHaveBeenCalled());
  });

  it("turns an alert on as soon as its switch moves", () => {
    renderSettings("notifications");
    fireEvent.click(screen.getByRole("switch", { name: "A backup finishes or fails" }));
    expect(setNotificationPreferences).toHaveBeenCalledTimes(1);
    const update = setNotificationPreferences.mock.calls[0][0] as (current: Record<string, unknown>) => Record<string, unknown>;
    expect(update({ backupReportsEnabled: false }).backupReportsEnabled).toBe(true);
  });

  it("changes the accent colour and the desktop widgets live", () => {
    renderSettings("appearance");
    fireEvent.click(screen.getByRole("radio", { name: "Green" }));
    expect(onAppearanceChange).toHaveBeenCalledWith({ accentColor: "#16A34A" });
    fireEvent.click(screen.getByRole("switch", { name: "Widgets on the desktop" }));
    expect(onAppearanceChange).toHaveBeenCalledWith({ widgetsEnabled: false });
  });
});

describe("settings helpers", () => {
  it("finds sections by the words they hold", () => {
    const security = SETTINGS_SECTIONS.find((section) => section.id === "security")!;
    expect(matchesSettingsSearch(security, "Firewall")).toBe(true);
    expect(matchesSettingsSearch(security, "wallpaper")).toBe(false);
  });

  it("says durations and schedules in words", () => {
    expect(formatDuration(3600)).toBe("1 hour");
    expect(formatDuration(600)).toBe("10 minutes");
    expect(formatDuration(172800)).toBe("2 days");
    expect(describeCron("0 3 * * 0")).toBe("Every Sunday at 03:00");
    expect(describeCron("*/5 * * * *")).toBe("*/5 * * * *");
  });

  it("names the browser and its system", () => {
    expect(browserName("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/141.0 Safari/537.36")).toBe(
      "Chrome on macOS",
    );
    expect(browserName("Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0")).toBe("Firefox on Linux");
  });

  it("draws one bar per night for two weeks", () => {
    const now = new Date(2026, 9, 7, 12);
    const at = (day: number, status: "completed" | "failed", size = 100) =>
      ({ id: `b${day}`, createdAt: new Date(2026, 9, day, 3).toISOString(), sizeBytes: size, status }) as SystemBackupSummary;
    const nights = backupNights([at(7, "completed", 200), at(6, "failed"), at(5, "completed", 100)], now);
    expect(nights).toHaveLength(14);
    expect(nights.at(-1)?.state).toBe("today");
    expect(nights.at(-2)?.state).toBe("failed");
    expect(nights.at(-3)?.state).toBe("ok");
    expect(nights.at(-4)?.state).toBe("none");
    expect(nights.at(-1)!.height).toBeGreaterThan(nights.at(-3)!.height);
  });
});
