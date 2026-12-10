import os from "node:os";

/**
 * The name alerts are signed with. In Docker, without `hostname:` in the
 * compose file, the host name is the container id ("3eba7457a3c0"), which
 * tells the reader nothing: say "Homeio" instead.
 */
export function serverName(hostname = os.hostname()) {
  const name = hostname.replace(/\.local$/, "");
  return !name || /^[0-9a-f]{12}$/.test(name) ? "Homeio" : name;
}
