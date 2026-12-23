import { readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * A Debian server sets its card up from /etc/network/interfaces, with a DHCP
 * client of its own. That client keeps running next to NetworkManager and puts
 * the router's address back beside a fixed one, at each renewal and each boot.
 */

const DHCP_CLIENTS = new Set(["dhclient", "dhcpcd", "udhcpc"]);
const STOP_WAIT_MS = 3_000;

/** `cmdline` as in /proc: arguments split by NUL, or a title with spaces (dhcpcd). */
function isDhcpClientFor(comm, cmdline, iface) {
  if (!DHCP_CLIENTS.has(comm) || /nm-dhcp|NetworkManager/.test(cmdline)) return false;
  const args = cmdline.split(/[\0 ]+/);
  return args.includes(iface) && !args.includes("-6");
}

async function findDhcpClients(iface) {
  const pids = (await readdir("/proc").catch(() => [])).filter((name) => /^\d+$/.test(name));
  const found = await Promise.all(
    pids.map(async (pid) => {
      try {
        const [comm, cmdline] = await Promise.all([readFile(`/proc/${pid}/comm`, "utf8"), readFile(`/proc/${pid}/cmdline`, "utf8")]);
        return isDhcpClientFor(comm.trim(), cmdline, iface) ? Number(pid) : null;
      } catch {
        return null; // gone meanwhile
      }
    }),
  );
  return found.filter((pid) => pid !== null);
}

function kill(pids, signal) {
  for (const pid of pids) {
    try {
      process.kill(pid, signal);
    } catch {
      // gone meanwhile
    }
  }
}

/** Stops the system's DHCP client on this card and waits: dhcpcd takes its address away as it leaves. */
async function stopDhcpClients(iface) {
  let pids = await findDhcpClients(iface);
  kill(pids, "SIGTERM");
  const deadline = Date.now() + STOP_WAIT_MS;
  while (pids.length > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    pids = await findDhcpClients(iface);
  }
  kill(pids, "SIGKILL");
}

/** Turns `iface X inet dhcp` into `manual`, so the client does not come back at the next boot. */
async function leaveDhcpToNetworkManager(iface, dir = "/etc/network") {
  const extra = await readdir(path.join(dir, "interfaces.d")).catch(() => []);
  for (const file of [path.join(dir, "interfaces"), ...extra.map((name) => path.join(dir, "interfaces.d", name))]) {
    const text = await readFile(file, "utf8").catch(() => null);
    if (text === null) continue;
    const next = text
      .split("\n")
      .flatMap((line) => {
        const [keyword, name, family, method] = line.trim().split(/\s+/);
        if (keyword !== "iface" || name !== iface || family !== "inet" || method !== "dhcp") return [line];
        return ["# Homeio: was dhcp. NetworkManager sets this card's address now.", line.replace(/\bdhcp\b(?!.*\bdhcp\b)/, "manual")];
      })
      .join("\n");
    if (next === text) continue;
    // Written beside, then renamed: a power cut must not leave half a network setup.
    const temporary = path.join(dir, `.${path.basename(file)}.homeio`);
    await writeFile(temporary, next, { mode: (await stat(file)).mode & 0o777 });
    await rename(temporary, file);
  }
}

export { isDhcpClientFor, leaveDhcpToNetworkManager, stopDhcpClients };
