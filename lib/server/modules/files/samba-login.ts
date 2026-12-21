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
/** Every share login is in it, and every shared folder lets it write. */
export const SHARE_GROUP = "homeio-share";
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

  await run("groupadd", ["-f", "-r", SHARE_GROUP], { loggableArgs: ["-f", "-r", SHARE_GROUP] });
  await run("usermod", ["-aG", SHARE_GROUP, username], { loggableArgs: ["-aG", SHARE_GROUP, username] });

  // -s reads the new password twice from stdin, so it never appears in a process list.
  await run("smbpasswd", ["-a", "-s", username], { input: `${password}\n${password}\n`, loggableArgs: ["-a", "-s", username] });
  await run("smbpasswd", ["-e", username], { loggableArgs: ["-e", username] });
}

/**
 * Lets share logins write in a shared folder, and in what Homeio adds to it
 * later (the default ACL). Folders belong to root, so without this Windows
 * could open a share but not copy anything into it. Walks the whole tree: a
 * folder that already has the default entry is left alone, so that entry goes
 * on last and a walk cut short by a restart is done again.
 */
export async function letShareLoginsWrite(folder: string) {
  if (!(await systemd.isAvailable())) return;
  await run("groupadd", ["-f", "-r", SHARE_GROUP], { loggableArgs: ["-f", "-r", SHARE_GROUP] });
  const { stdout } = await run("getfacl", ["-p", folder], { loggableArgs: ["-p", folder] });
  if (stdout.includes(`default:group:${SHARE_GROUP}:rwx`)) return;
  for (const entry of [`g:${SHARE_GROUP}:rwX`, `d:g:${SHARE_GROUP}:rwX`]) {
    const args = ["-R", "-m", entry, folder];
    // Millions of files on a hard drive take a while, and nothing waits for this.
    await run("setfacl", args, { loggableArgs: args, timeoutMs: 6 * 60 * 60_000 });
  }
}

/** For the auth paths: a Samba hiccup must never fail a sign-in. */
export function syncSambaLoginInBackground(username: string, password: string) {
  void syncSambaLogin(username, password).catch((error) => {
    console.error(`[files] Could not set the shared-folder login for ${username}:`, error instanceof Error ? error.message : error);
  });
}
