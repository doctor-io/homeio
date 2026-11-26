import "server-only";

import nodemailer from "nodemailer";
import { logServerAction } from "@/lib/server/logging/logger";
import { quietNow } from "@/lib/server/modules/notifications/quiet-hours";
import { serverName } from "@/lib/server/modules/notifications/server-name";
import { openSecret, readSetting, sealSecret, writeSetting } from "@/lib/server/modules/system/settings-store";
import type { NotificationRecord, SmtpConfig, SmtpSecurity } from "@/lib/shared/contracts/notifications";

/**
 * Email through the user's own mail account (SMTP). Alerts go to the "Send as"
 * address: on a home server that is the owner writing to themself. Quiet hours
 * hold them back like push.
 */

export class EmailError extends Error {}

type Stored = Omit<SmtpConfig, "hasPassword">;
const SECURITY: SmtpSecurity[] = ["starttls", "tls", "none"];
const EMPTY: Stored = { host: "", port: 587, security: "starttls", username: "", from: "", alerts: true };

function parse(raw: unknown): Stored {
  const v = (raw ?? {}) as Partial<Stored>;
  return {
    host: typeof v.host === "string" ? v.host : "",
    port: Number.isInteger(v.port) && v.port! > 0 && v.port! < 65536 ? v.port! : 587,
    security: SECURITY.includes(v.security as SmtpSecurity) ? (v.security as SmtpSecurity) : "starttls",
    username: typeof v.username === "string" ? v.username : "",
    from: typeof v.from === "string" ? v.from : "",
    alerts: v.alerts !== false,
  };
}

export async function readSmtp(): Promise<SmtpConfig> {
  return { ...parse(await readSetting("smtpJson")), hasPassword: Boolean(await readSetting("smtpPasswordSecret")) };
}

/** `password`: undefined keeps the saved one, "" removes it. */
export async function writeSmtp(input: Partial<Stored> & { password?: string }): Promise<SmtpConfig> {
  const next = parse({ ...EMPTY, ...input });
  next.host = next.host.trim();
  next.from = next.from.trim();
  if (next.host && !/^[a-z0-9.-]+$/i.test(next.host)) throw new EmailError("The server is a name like smtp.gmail.com");
  if (next.host && !/@/.test(next.from)) throw new EmailError("Send as needs an email address");
  await writeSetting("smtpJson", next);
  if (input.password !== undefined) await writeSetting("smtpPasswordSecret", sealSecret(input.password || null));
  return readSmtp();
}

async function transport() {
  const config = parse(await readSetting("smtpJson"));
  if (!config.host || !config.from) throw new EmailError("Set up email first");
  const password = openSecret(await readSetting("smtpPasswordSecret"));
  const mailer = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.security === "tls",
    requireTLS: config.security === "starttls",
    ignoreTLS: config.security === "none",
    auth: config.username ? { user: config.username, pass: password ?? "" } : undefined,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
  });
  return { config, mailer };
}

export async function sendEmail(subject: string, text: string, to?: string) {
  const { config, mailer } = await transport();
  try {
    await mailer.sendMail({ from: config.from, to: to ?? config.from, subject, text });
  } catch (error) {
    throw new EmailError(emailFailure(error instanceof Error ? error.message : String(error)));
  }
}

/** What the mail server or OpenSSL said, in words for the dialog. */
export function emailFailure(message: string) {
  if (/auth|535|534/i.test(message)) return "The server refused the username or password";
  if (/wrong version number|packet length too long/i.test(message)) {
    return "This port does not use TLS. Pick STARTTLS (usually port 587) or None";
  }
  if (/STARTTLS: 5\d\d/i.test(message)) return "This server does not offer STARTTLS. Pick TLS (usually port 465) or None";
  return `Could not send: ${message.trim()}`;
}

export const sendTestEmail = () => sendEmail("Homeio test email", `Email from ${serverName()} works. Alerts will arrive here.`);

/** Called for every new notification; never throws. */
export async function dispatchEmail(notification: NotificationRecord) {
  try {
    const config = parse(await readSetting("smtpJson"));
    if (!config.host || !config.alerts) return;
    if (await quietNow(notification.kind)) return;
    await sendEmail(`${notification.title} · ${serverName()}`, notification.body);
  } catch (error) {
    logServerAction({ level: "warn", layer: "service", action: "notifications.email.failed", status: "error", error });
  }
}
