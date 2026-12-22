import "server-only";

import { logServerAction } from "@/lib/server/logging/logger";
import { createNotification } from "@/lib/server/modules/notifications/service";
import { markNoticeSent, readRemoteAccess, refreshRemoteAccess } from "@/lib/server/modules/remote-access/service";
import { REMOTE_ACCESS_NOTICES as TITLES, type RemoteAccessAccount } from "@/lib/shared/contracts/remote-access";

const HOUR = 3_600_000;
const dayOf = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "long" });

/** Midnights between now and then on this server's clock, so "tomorrow" is tomorrow. */
function daysUntil(ms: number, now: number) {
  const midnight = (t: number) => new Date(t).setHours(0, 0, 0, 0);
  return Math.round((midnight(ms) - midnight(now)) / (24 * HOUR));
}
const inDays = (days: number) => (days <= 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`);

/** What to tell the owner now, or null. The key changes with each step and each new end date. Board CTrialEndX 1-4. */
export function accountNotice(account: RemoteAccessAccount, domain: string, now = Date.now()) {
  const { accessUntil: end, nameKeptUntil: kept } = account;
  if (account.status === "trial") {
    const days = daysUntil(end, now);
    if (days > 7) return null;
    return {
      key: `${days > 1 ? "week" : "day"}:${end}`,
      title: `${TITLES.trialEnds} ${inDays(days)}`,
      body: days > 1 ? `On ${dayOf(end)}, ${domain} stops opening from outside. Nothing is charged.` : `After that, ${domain} only opens at home.`,
    };
  }
  // Expired before its end date: paused by the relay's admin, a plan would not help. Past the last date: the name is about to go.
  if (account.status !== "expired" || end > now || kept <= now) return null;
  const left = daysUntil(kept, now);
  if (left <= 7) return { key: `release:${end}`, title: `${TITLES.release} ${inDays(left)}`, body: `After ${dayOf(kept)}, someone else can take ${domain}.` };
  return { key: `ended:${end}`, title: TITLES.paused, body: `Your ${account.plan ? "Premium plan" : "trial"} has ended. ${domain} is kept for you until ${dayOf(kept)}.` };
}

/** One look at the account: forgets an address the relay released, and sends the notice that is due, once. */
export async function checkRemoteAccess() {
  try {
    const { account, domain } = await refreshRemoteAccess();
    const notice = account && domain ? accountNotice(account, domain) : null;
    if (!notice || (await readRemoteAccess()).notice === notice.key) return;
    await createNotification({ title: notice.title, body: notice.body, kind: "info", category: "other" });
    await markNoticeSent(notice.key);
  } catch (error) {
    logServerAction({ level: "warn", layer: "service", action: "remote-access.check", status: "error", message: "Remote access check failed", error });
  }
}

let started = false;
export function startRemoteAccessChecks() {
  if (started) return;
  started = true;
  setTimeout(() => void checkRemoteAccess(), 60_000).unref();
  setInterval(() => void checkRemoteAccess(), HOUR).unref();
}
