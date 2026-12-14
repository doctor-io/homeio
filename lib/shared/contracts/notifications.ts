import type { McpApproval } from "@/lib/shared/contracts/mcp";

/**
 * Security notifications are recognised by title, because the server writes
 * them without knowing the viewer's preferences — a failed sign-in has no
 * session to read a setting from — and the desktop decides whether to show
 * them. One constant, so the producer and the filter cannot drift apart.
 */
export const SECURITY_NOTIFICATION_TITLE = "Failed sign-in attempts";

export type NotificationKind = "info" | "success" | "error";

/** What it is about; the phone app lets people choose which of these to push. */
export const NOTIFICATION_CATEGORIES = ["apps", "security", "maintenance", "other"] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

export type NotificationRecord = {
  id: string;
  title: string;
  body: string;
  kind: NotificationKind;
  category: NotificationCategory;
  read: boolean;
  createdAt: string;
};

export type NotificationsListResponse = {
  notifications: NotificationRecord[];
};

export type NotificationSseEvent =
  | { type: "notification.created"; notification: NotificationRecord }
  | { type: "notification.read-all" }
  | { type: "notification.cleared" }
  /** The AI assistants' requests still waiting for an answer, sent whole on every change. */
  | { type: "mcp.approvals"; pending: McpApproval[] };

/** Settings › Notifications › Quiet hours. Days: 0 = Sunday … 6 = Saturday. */
export type QuietHours = { enabled: boolean; from: string; to: string; days: number[]; ringErrors: boolean };

export type WebhookFormat = "json" | "discord" | "slack" | "homeassistant";
/** Settings › Integrations › Webhooks. `url` is masked when listed: it is often the only secret. */
export type Webhook = { id: string; url: string; format: WebhookFormat; categories: NotificationCategory[] };

export type SmtpSecurity = "starttls" | "tls" | "none";
/** Settings › Integrations › Email. Alerts go to the "Send as" address. */
export type SmtpConfig = { host: string; port: number; security: SmtpSecurity; username: string; from: string; alerts: boolean; hasPassword: boolean };

/** A phone with the Homeio app that gets alerts as push (Premium, sent through homeio.me). */
export type PushDevice = { id: string; name: string; showContent: boolean; createdAt: string; lastPushAt: string | null };

/** none: no homeio.me account on this server; expired: trial or plan ended. */
export type PushPlan = "none" | "trial" | "active" | "expired";

export type PushStatus = { plan: PushPlan; devices: PushDevice[] };
