import "server-only";

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import os from "node:os";
import type { TerminalAccountState } from "@/lib/shared/contracts/terminal";
import { readSetting, writeSetting } from "@/lib/server/modules/system/settings-store";
import { isContainerRuntime } from "@/lib/server/modules/system/update-service";

/**
 * Settings › Advanced › Terminal account (#103): which Linux account the
 * Terminal opens as. Unset keeps the account Homeio runs as (root on a script
 * install), so a server that updates keeps the shell it had; new installs get
 * the installer's account through HOMEIO_TERMINAL_USER.
 */

export type LinuxAccount = { name: string; uid: number; home: string; shell: string };

export class TerminalAccountError extends Error {}

const NO_LOGIN = /(nologin|false|sync|halt|shutdown)$/;

/** Accounts a person signs in with: root, and regular users (uid 1000 to 59999) with a real shell. */
export function parsePasswd(text: string): LinuxAccount[] {
  const accounts: LinuxAccount[] = [];
  for (const line of text.split("\n")) {
    const [name, , uidText, , , home, shell] = line.trim().split(":");
    const uid = Number(uidText);
    if (!name || !Number.isInteger(uid) || !shell || NO_LOGIN.test(shell)) continue;
    if (uid !== 0 && (uid < 1000 || uid >= 60000)) continue;
    accounts.push({ name, uid, home: home || "/", shell });
  }
  return accounts.sort((a, b) => (a.uid === 0 ? -1 : b.uid === 0 ? 1 : a.name.localeCompare(b.name)));
}

export async function listLinuxAccounts() {
  return parsePasswd(await readFile("/etc/passwd", "utf8").catch(() => ""));
}

function serviceAccountName() {
  try {
    return os.userInfo().username;
  } catch {
    return "root";
  }
}

/** Why the Terminal can only open as the account Homeio runs as, or null when it can open any. */
function unavailableReason() {
  if (os.platform() !== "linux") return "Only on a Linux server";
  if (isContainerRuntime()) return "Only on a server install. On Docker the Terminal runs inside Homeio’s container";
  if (process.getuid?.() !== 0) return `Homeio runs as ${serviceAccountName()}, so the Terminal opens as that account`;
  return null;
}

async function chosenName() {
  const stored = (await readSetting("terminalAccount"))?.trim();
  return stored || process.env.HOMEIO_TERMINAL_USER?.trim() || null;
}

export async function readTerminalAccount(needsCode: boolean): Promise<TerminalAccountState> {
  const reason = unavailableReason();
  const accounts = reason ? [] : await listLinuxAccounts();
  const account = reason ? serviceAccountName() : ((await chosenName()) ?? serviceAccountName());
  return {
    available: reason === null,
    reason,
    account,
    accounts: accounts.map((entry) => ({ name: entry.name, root: entry.uid === 0 })),
    needsCode,
  };
}

/** Whether moving the Terminal to this account gives it root: the caller asks for proof first. */
export async function isRootAccount(name: string) {
  return (await listLinuxAccounts()).some((entry) => entry.name === name && entry.uid === 0);
}

export async function setTerminalAccount(name: string) {
  const reason = unavailableReason();
  if (reason) throw new TerminalAccountError(reason);
  if (!(await listLinuxAccounts()).some((entry) => entry.name === name)) {
    throw new TerminalAccountError("No account by that name can sign in on this server");
  }
  await writeSetting("terminalAccount", name);
}

/**
 * Who a new Terminal opens as. `service` is the account Homeio runs as, opened
 * as before; `missing` is an account chosen once and since removed, which opens
 * nothing rather than falling back to root.
 */
export type TerminalTarget = { kind: "service" } | { kind: "account"; account: LinuxAccount } | { kind: "missing"; name: string };

export async function resolveTerminalTarget(): Promise<TerminalTarget> {
  if (unavailableReason()) return { kind: "service" };
  const name = await chosenName();
  if (!name || name === serviceAccountName()) return { kind: "service" };
  const account = (await listLinuxAccounts()).find((entry) => entry.name === name);
  return account ? { kind: "account", account } : { kind: "missing", name };
}

/** runuser starts a login shell as the account; it lives in sbin, which systemd's PATH may lack. */
export function runuserPath() {
  return ["/usr/sbin/runuser", "/sbin/runuser", "/usr/bin/runuser"].find((candidate) => existsSync(candidate)) ?? "runuser";
}
