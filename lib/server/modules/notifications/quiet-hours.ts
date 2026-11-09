import "server-only";

import type { NotificationKind, QuietHours } from "@/lib/shared/contracts/notifications";
import { readSetting, writeSetting } from "@/lib/server/modules/system/settings-store";

export const DEFAULT_QUIET_HOURS: QuietHours = { enabled: false, from: "23:00", to: "07:00", days: [0, 1, 2, 3, 4, 5, 6], ringErrors: false };
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export function parseQuietHours(raw: unknown): QuietHours {
  const value = (raw ?? {}) as Partial<QuietHours>;
  return {
    enabled: value.enabled === true,
    from: typeof value.from === "string" && TIME.test(value.from) ? value.from : DEFAULT_QUIET_HOURS.from,
    to: typeof value.to === "string" && TIME.test(value.to) ? value.to : DEFAULT_QUIET_HOURS.to,
    days: Array.isArray(value.days) ? [...new Set(value.days.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort() : DEFAULT_QUIET_HOURS.days,
    ringErrors: value.ringErrors === true,
  };
}

const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

/**
 * Whether a notification of this kind stays silent now. A night that crosses
 * midnight belongs to the day it started: Friday 23:00 → Saturday 07:00 is
 * Friday's, so turning Saturday off still keeps Friday night quiet.
 */
export function isQuiet(hours: QuietHours, kind: NotificationKind, now = new Date()): boolean {
  if (!hours.enabled) return false;
  if (hours.ringErrors && kind === "error") return false;
  const m = now.getHours() * 60 + now.getMinutes();
  const from = minutes(hours.from);
  const to = minutes(hours.to);
  if (from === to) return false;
  let startDay = now.getDay();
  if (from < to) {
    if (m < from || m >= to) return false;
  } else if (m >= from) {
    // Evening part: started today.
  } else if (m < to) {
    startDay = (startDay + 6) % 7;
  } else return false;
  return hours.days.includes(startDay);
}

export async function readQuietHours() {
  return parseQuietHours(await readSetting("quietHoursJson"));
}

export async function writeQuietHours(input: unknown) {
  const hours = parseQuietHours(input);
  await writeSetting("quietHoursJson", hours);
  return hours;
}

/** For the senders that reach a person (push, email); webhooks are for machines and always go. */
export async function quietNow(kind: NotificationKind) {
  return isQuiet(await readQuietHours(), kind);
}
