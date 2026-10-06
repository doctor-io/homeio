import type { HomeioIconName } from "@/components/icons/icon-assets";

/**
 * The single source of truth for what the desktop can open.
 *
 * The window host, the taskbar and the launcher all read this list, so a
 * desktop app is declared once. Window contents are not here — they close over
 * shell state and live in the shell's window registry, keyed by the same id.
 */

export type DesktopWindowId =
  | "files"
  | "settings"
  | "monitor"
  | "notifications"
  | "app-store"
  | "custom-install"
  | "app-settings"
  | "terminal"
  | "disk-manager";

export type DesktopWindowSpec = {
  id: DesktopWindowId;
  /** Title bar text. A window whose title is dynamic overrides it at render. */
  title: string;
  icon: HomeioIconName;
  defaultWidth: number;
  defaultHeight: number;
  /** Second line of this window's entry in the launcher search. */
  commandSubtitle: string;
  /** Shown in the launcher's "Homeio" grid. */
  inLauncher: boolean;
  /** The app lays its own panels on the glass; see Window's `bare`. */
  bare?: boolean;
};

export const DESKTOP_WINDOWS: DesktopWindowSpec[] = [
  {
    id: "files",
    title: "Files",
    icon: "files",
    defaultWidth: 1100,
    defaultHeight: 700,
    commandSubtitle: "Folder and file browser",
    inLauncher: true,
    bare: true,
  },
  {
    id: "terminal",
    title: "Terminal",
    icon: "terminal",
    defaultWidth: 980,
    defaultHeight: 620,
    commandSubtitle: "Shell and logs",
    inLauncher: true,
  },
  {
    id: "monitor",
    title: "Monitor",
    icon: "monitor",
    defaultWidth: 1120,
    defaultHeight: 720,
    commandSubtitle: "System performance",
    inLauncher: true,
  },
  {
    id: "app-store",
    title: "App Store",
    icon: "app-store",
    defaultWidth: 1200,
    defaultHeight: 782,
    commandSubtitle: "Browse and install apps",
    inLauncher: true,
    bare: true,
  },
  {
    id: "disk-manager",
    title: "Disks",
    icon: "storage",
    defaultWidth: 980,
    defaultHeight: 640,
    commandSubtitle: "Disks and partitions",
    inLauncher: true,
  },
  {
    id: "settings",
    title: "Settings",
    icon: "settings",
    defaultWidth: 980,
    defaultHeight: 680,
    commandSubtitle: "System preferences",
    inLauncher: true,
  },
  {
    id: "notifications",
    title: "Notifications",
    icon: "system",
    defaultWidth: 640,
    defaultHeight: 520,
    commandSubtitle: "Activity feed",
    inLauncher: false,
  },
  {
    id: "custom-install",
    title: "Install a custom app",
    icon: "containers",
    defaultWidth: 760,
    defaultHeight: 640,
    commandSubtitle: "Install from a compose file",
    inLauncher: false,
  },
  {
    id: "app-settings",
    title: "App settings",
    icon: "apps",
    defaultWidth: 920,
    defaultHeight: 700,
    commandSubtitle: "App configuration",
    inLauncher: false,
  },
];

export const DESKTOP_WINDOWS_BY_ID = new Map(
  DESKTOP_WINDOWS.map((spec) => [spec.id, spec] as const),
);

/** Always in the taskbar, in this order; other open windows follow a separator. */
export const TASKBAR_PINNED: DesktopWindowId[] = [
  "files",
  "terminal",
  "monitor",
  "app-store",
  "settings",
];
