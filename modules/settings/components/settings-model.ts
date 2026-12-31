import type { HomeioIconName } from "@/components/icons/icon-assets";
import {
  SYSTEM_SECURITY_BAN_DURATION_MAX,
  SYSTEM_SECURITY_BAN_DURATION_MIN,
  SYSTEM_SECURITY_MAX_RETRIES_MAX,
  SYSTEM_SECURITY_MAX_RETRIES_MIN,
} from "@/lib/shared/contracts/system";
import type { useDesktopPreferences } from "@/hooks/useDesktopPreferences";
import type { useSettingsBackend } from "@/modules/settings/hooks/useSettingsBackend";

/**
 * The single source of truth for what settings sections exist. Holds metadata
 * only, so the launcher can search the sections without pulling in the window.
 */

export type SettingsBackend = ReturnType<typeof useSettingsBackend>;
export type DesktopPreferencesApi = ReturnType<typeof useDesktopPreferences>;

export type SettingsSectionId =
  | "general"
  | "appearance"
  | "updates"
  | "network"
  | "storage"
  | "docker"
  | "integrations"
  | "scheduled-tasks"
  | "backup"
  | "ha"
  | "users"
  | "security"
  | "notifications"
  | "power"
  | "advanced"
  | "about";

export type SettingsSection = {
  id: SettingsSectionId;
  label: string;
  /** The small line above the title, and where the sidebar leaves a gap. */
  group: string;
  icon: HomeioIconName;
};

/** In the canvas's order; a new group starts with a gap in the sidebar. */
export const SETTINGS_SECTIONS: SettingsSection[] = [
  { id: "general", label: "General", group: "System", icon: "settings-general" },
  { id: "appearance", label: "Appearance", group: "System", icon: "appearance" },
  { id: "updates", label: "Updates", group: "System", icon: "update" },
  { id: "network", label: "Network", group: "Network and storage", icon: "network" },
  { id: "storage", label: "Storage", group: "Network and storage", icon: "storage" },
  { id: "docker", label: "Docker", group: "Network and storage", icon: "apps" },
  { id: "integrations", label: "Integrations", group: "Integrations", icon: "integrations" },
  { id: "scheduled-tasks", label: "Scheduled tasks", group: "Maintenance", icon: "scheduled-tasks" },
  { id: "backup", label: "Backup and restore", group: "Maintenance", icon: "backup" },
  { id: "ha", label: "Backup computer", group: "Maintenance", icon: "auto-heal" },
  { id: "users", label: "Account and access", group: "Access", icon: "users" },
  { id: "security", label: "Security", group: "Access", icon: "secret-key" },
  { id: "notifications", label: "Notifications", group: "Access", icon: "do-not-disturb" },
  { id: "power", label: "Power", group: "Server", icon: "power-off" },
  { id: "advanced", label: "Advanced", group: "Server", icon: "advanced" },
  { id: "about", label: "About Homeio", group: "Homeio", icon: "homeio-box" },
];

/** Stable identity, so consumers can pass it to hook dependency arrays. */
export const SETTINGS_SECTION_IDS: SettingsSectionId[] = SETTINGS_SECTIONS.map((section) => section.id);

export function isSettingsSectionId(value: string | null | undefined): value is SettingsSectionId {
  return Boolean(value) && SETTINGS_SECTION_IDS.includes(value as SettingsSectionId);
}

/** Words that find a section from the sidebar search besides its name. */
export const SETTINGS_SEARCH_WORDS: Record<SettingsSectionId, string> = {
  general: "name hostname time zone timezone language hardware processor memory clock weather homeio.me premium plan trial subscription billing",
  appearance: "theme dark light wallpaper accent colour color taskbar widgets motion transparency",
  updates: "update upgrade version release apps channel",
  network: "ip address dns router gateway tailscale cloudflare tunnel domain wifi ethernet remote access homeio.me",
  storage: "disk disks drive usb nas share shared folders smart raid space",
  docker: "containers images volumes prune clean engine compose",
  integrations: "tailscale cloudflare google drive email smtp webhook home assistant",
  "scheduled-tasks": "task cron schedule script command automation",
  backup: "backup restore archive retention snapshot",
  ha: "backup computer main computer copy latest data switch high availability ha cluster failover failback standby primary replica replication switchover",
  users: "user account password two-factor 2fa phone pair devices passkey",
  security: "firewall fail2ban ban intrusion ports sign-in",
  notifications: "alerts email quiet thresholds",
  power: "restart reboot shut down shutdown reset erase factory",
  advanced: "logs terminal telemetry usage stats ssh",
  about: "about version release notes github discord community sponsor support coffee source code licence license",
};

export function matchesSettingsSearch(section: SettingsSection, query: string) {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return `${section.label} ${SETTINGS_SEARCH_WORDS[section.id]}`.toLowerCase().includes(needle);
}

export type DayOfWeek = "monday" | "tuesday" | "wednesday" | "thursday" | "friday" | "saturday" | "sunday";

export const DAY_OF_WEEK_OPTIONS: DayOfWeek[] = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
];

export const SCHEDULE_TIME_OPTIONS = Array.from({ length: 24 }, (_, hour) => `${String(hour).padStart(2, "0")}:00`);

export function capitalize(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/** "every night at 03:00", "every Sunday at 04:00". */
export function describeSchedule(schedule: { frequency: "daily" | "weekly"; dayOfWeek: string; time: string }) {
  return schedule.frequency === "daily"
    ? `Every night at ${schedule.time}`
    : `Every ${capitalize(schedule.dayOfWeek)} at ${schedule.time}`;
}

export function normalizeHostnameDraft(hostname: string) {
  return hostname.trim().toLowerCase().replace(/\s+/g, "");
}

export function isValidHostname(hostname: string) {
  return /^[a-z0-9][a-z0-9.-]{0,62}$/.test(hostname);
}

export function isBackupTimeValid(time: string) {
  return /^\d{2}:\d{2}$/.test(time);
}

export function isBackupRetentionCountValid(retentionCount: number) {
  return Number.isInteger(retentionCount) && retentionCount >= 1 && retentionCount <= 365;
}

export function isMaxRetriesValid(value: number) {
  return Number.isInteger(value) && value >= SYSTEM_SECURITY_MAX_RETRIES_MIN && value <= SYSTEM_SECURITY_MAX_RETRIES_MAX;
}

export function isBanDurationValid(value: number) {
  return Number.isInteger(value) && value >= SYSTEM_SECURITY_BAN_DURATION_MIN && value <= SYSTEM_SECURITY_BAN_DURATION_MAX;
}

export function isThresholdValid(value: number, max = 100) {
  return Number.isInteger(value) && value >= 1 && value <= max;
}

/** 3600 → "1 hour", 600 → "10 minutes", 86400 → "1 day". */
export function formatDuration(seconds: number) {
  if (seconds % 86_400 === 0) return seconds === 86_400 ? "1 day" : `${seconds / 86_400} days`;
  if (seconds % 3_600 === 0) return seconds === 3_600 ? "1 hour" : `${seconds / 3_600} hours`;
  const minutes = Math.round(seconds / 60);
  return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}

/** Decimal units, as disks are sold: "512 GB", "1.4 TB". */
export function formatSize(bytes: number | null | undefined) {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return "—";
  if (bytes >= 1e12) return `${(bytes / 1e12).toFixed(bytes >= 1e13 ? 0 : 1)} TB`;
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(bytes >= 1e11 ? 0 : 1)} GB`;
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
  if (bytes >= 1e3) return `${Math.round(bytes / 1e3)} KB`;
  return `${bytes} B`;
}

/** 300000 s → "3 days 11 h", 5400 → "1 h 30 min". */
export function formatUptimeShort(seconds: number | null | undefined) {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return null;
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  if (days > 0) return `${days} ${days === 1 ? "day" : "days"} ${hours} h`;
  if (hours > 0) return `${hours} h ${minutes} min`;
  return `${minutes} min`;
}

/** "today, 03:04", "yesterday, 03:00", "12 Sep, 03:00". */
export function formatWhen(iso: string | null | undefined, now = new Date()) {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const time = date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (day === today) return `today, ${time}`;
  // Rounded, so a night with a clock change still counts as one day.
  if (Math.round((today - day) / 86_400_000) === 1) return `yesterday, ${time}`;
  return `${date.toLocaleDateString(undefined, { day: "numeric", month: "short" })}, ${time}`;
}
