import "server-only";

import { run } from "@/lib/server/platform/process";
import * as systemd from "@/lib/server/platform/systemd";

/**
 * Shared folders sign in with the Homeio account.
 *
 * Windows 11 refuses guest access to SMB shares, so a share needs a real
 * login. Samba keeps its own password list, tied to Linux accounts, and Homeio
 * only stores a hash it cannot hand over. So whenever Homeio holds the plain
 * password (sign-in, sign-up, unlock, password change) it gives Samba the
 * same one, creating a no-login Linux account behind it if there is none.
 */

const MARKER = "Homeio share login";
const NOBODY_UID = 65534;

async function linuxAccount(username: string) {
  const { stdout, exitCode } = await run("getent", ["passwd", username], {
    loggableArgs: ["passwd", username],
    allowedExitCodes: [2], // 2: no such account
  });
  if (exitCode !== 0) return null;
  const [, , uid, , comment] = stdout.trim().split(":");
  return { uid: Number(uid), comment: comment ?? "" };
}

export async function syncSambaLogin(username: string, password: string) {
  if (!(await systemd.isAvailable())) return; // Docker: no host Samba to configure

  const account = await linuxAccount(username);
  if (!account) {
    await run("useradd", ["--system", "--no-create-home", "--shell", "/usr/sbin/nologin", "--comment", MARKER, username], {
      loggableArgs: ["--system", "--no-create-home", "--shell", "/usr/sbin/nologin", "--comment", MARKER, username],
    });
  } else if (account.comment !== MARKER && (account.uid < 1000 || account.uid === NOBODY_UID)) {
    // root, daemon, www-data…: a Homeio account named like one must not get a Samba password for it.
    return;
  }

  // -s reads the new password twice from stdin, so it never appears in a process list.
  await run("smbpasswd", ["-a", "-s", username], { input: `${password}\n${password}\n`, loggableArgs: ["-a", "-s", username] });
  await run("smbpasswd", ["-e", username], { loggableArgs: ["-e", username] });
}

/** For the auth paths: a Samba hiccup must never fail a sign-in. */
export function syncSambaLoginInBackground(username: string, password: string) {
  void syncSambaLogin(username, password).catch((error) => {
    console.error(`[files] Could not set the shared-folder login for ${username}:`, error instanceof Error ? error.message : error);
  });
}
