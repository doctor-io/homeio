import "server-only";

import { access, rm } from "node:fs/promises";
import { logServerAction } from "@/lib/server/logging/logger";
import { clearTotpEnrollment, listUsersWithTwoFactor } from "@/lib/server/modules/auth/repository";
import { decryptSecret } from "@/lib/server/modules/auth/totp-crypto";
import { createNotification } from "@/lib/server/modules/notifications/service";

/** Left by the restore script once the accounts of a backup are in the database. */
export const ACCOUNTS_RESTORED_PATH = "/var/lib/homeio/accounts-restored";

/**
 * Two-factor codes are sealed with this server's own secret, which is not in a
 * backup. Restored on another server they open nothing, backup codes included,
 * and nobody could sign in again. Turned off then, as a settings import does.
 * Only after a restore: a secret changed by hand must not remove a second factor.
 */
export async function turnOffUnreadableTwoFactor(marker = ACCOUNTS_RESTORED_PATH) {
  if (!(await access(marker).then(() => true, () => false))) return;
  try {
    let turnedOff = 0;
    for (const user of await listUsersWithTwoFactor()) {
      try {
        decryptSecret(user.totpSecret ?? "");
      } catch {
        await clearTotpEnrollment(user.id);
        turnedOff += 1;
      }
    }
    if (turnedOff > 0) {
      logServerAction({ layer: "system", action: "auth.2fa.restore", status: "success", message: "Two-factor from another server turned off", meta: { accounts: turnedOff } });
      await createNotification({
        title: "Two-factor is off",
        body: "The backup came from another server, so its codes can't be read here. Turn it on again in Settings, under Account and access.",
        kind: "error",
        category: "security",
      });
    }
    await rm(marker, { force: true });
  } catch (error) {
    // The marker stays: the next start tries again.
    logServerAction({ level: "error", layer: "system", action: "auth.2fa.restore", status: "error", message: error instanceof Error ? error.message : String(error) });
  }
}
