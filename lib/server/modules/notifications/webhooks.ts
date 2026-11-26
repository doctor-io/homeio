import "server-only";

import { randomUUID } from "node:crypto";
import { logServerAction } from "@/lib/server/logging/logger";
import { serverName } from "@/lib/server/modules/notifications/server-name";
import { openSecret, readSetting, sealSecret, writeSetting } from "@/lib/server/modules/system/settings-store";
import { NOTIFICATION_CATEGORIES, type NotificationCategory, type NotificationRecord, type Webhook, type WebhookFormat } from "@/lib/shared/contracts/notifications";

/**
 * Webhooks: Homeio POSTs each notification of the chosen kinds to an address.
 * The list is stored encrypted, because a Discord or Slack webhook URL is a
 * password in all but name. Not held back by quiet hours: these are for machines.
 */

const FORMATS: WebhookFormat[] = ["json", "discord", "slack", "homeassistant"];
const MAX_WEBHOOKS = 10;
const TIMEOUT_MS = 10_000;

export class WebhookError extends Error {}

async function readAll(): Promise<Webhook[]> {
  const plain = openSecret(await readSetting("webhooksSecret"));
  if (!plain) return [];
  try {
    return JSON.parse(plain) as Webhook[];
  } catch {
    return [];
  }
}

const saveAll = (hooks: Webhook[]) => writeSetting("webhooksSecret", sealSecret(hooks.length ? JSON.stringify(hooks) : null));

/** "https://discord.com/api/webhooks/123/abc" → "https://discord.com/…/abc" minus the secret part. */
export function maskUrl(url: string) {
  try {
    const parsed = new URL(url);
    return parsed.pathname.length > 1 ? `${parsed.origin}/…` : parsed.origin;
  } catch {
    return "…";
  }
}

export async function listWebhooks(): Promise<Webhook[]> {
  return (await readAll()).map((hook) => ({ ...hook, url: maskUrl(hook.url) }));
}

export function checkWebhook(input: { url?: unknown; format?: unknown; categories?: unknown }) {
  const url = String(input.url ?? "").trim();
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new WebhookError("Enter the full address, starting with https://");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new WebhookError("Enter an http:// or https:// address");
  const format = FORMATS.includes(input.format as WebhookFormat) ? (input.format as WebhookFormat) : "json";
  const categories = Array.isArray(input.categories)
    ? NOTIFICATION_CATEGORIES.filter((category) => (input.categories as unknown[]).includes(category))
    : [];
  if (categories.length === 0) throw new WebhookError("Pick at least one kind of alert");
  return { url, format, categories };
}

export async function addWebhook(input: { url?: unknown; format?: unknown; categories?: unknown }): Promise<Webhook> {
  const hook = { id: randomUUID(), ...checkWebhook(input) };
  const hooks = await readAll();
  if (hooks.length >= MAX_WEBHOOKS) throw new WebhookError(`Up to ${MAX_WEBHOOKS} webhooks`);
  await saveAll([...hooks, hook]);
  return { ...hook, url: maskUrl(hook.url) };
}

export async function removeWebhook(id: string) {
  await saveAll((await readAll()).filter((hook) => hook.id !== id));
}

/** The body each service expects. */
export function webhookBody(format: WebhookFormat, n: Pick<NotificationRecord, "title" | "body" | "kind" | "category" | "createdAt">, server = serverName()) {
  if (format === "discord") return { content: `**${n.title}** · ${server}\n${n.body}`.slice(0, 2000) };
  if (format === "slack") return { text: `*${n.title}* · ${server}\n${n.body}` };
  return { title: n.title, body: n.body, kind: n.kind, category: n.category, createdAt: n.createdAt, server };
}

async function post(url: string, body: unknown) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "Homeio" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
    redirect: "error",
  });
  if (!response.ok) throw new WebhookError(`The address answered ${response.status}`);
}

/** "Send a test" in the dialog, for an address not saved yet. */
export async function testWebhook(input: { url?: unknown; format?: unknown }) {
  const { url, format } = checkWebhook({ ...input, categories: ["other"] });
  const sample = { title: "Homeio test", body: "Webhooks are wired up. Real alerts will arrive here.", kind: "success" as const, category: "other" as NotificationCategory, createdAt: new Date().toISOString() };
  try {
    await post(url, webhookBody(format, sample));
  } catch (error) {
    if (error instanceof WebhookError) throw error;
    throw new WebhookError(`Could not reach ${new URL(url).host}`);
  }
}

/** Called for every new notification; never throws. */
export async function dispatchWebhooks(notification: NotificationRecord) {
  try {
    const hooks = (await readAll()).filter((hook) => hook.categories.includes(notification.category));
    await Promise.all(
      hooks.map((hook) =>
        post(hook.url, webhookBody(hook.format, notification)).catch((error) =>
          logServerAction({ level: "warn", layer: "service", action: "notifications.webhook.failed", status: "error", message: `Webhook to ${maskUrl(hook.url)} failed`, error }),
        ),
      ),
    );
  } catch (error) {
    logServerAction({ level: "warn", layer: "service", action: "notifications.webhook.failed", status: "error", error });
  }
}
