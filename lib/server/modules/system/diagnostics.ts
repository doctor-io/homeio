import "server-only";

import { readFile } from "node:fs/promises";
import { parseOsRelease } from "@/lib/server/platform/os-release";
import { isAvailable } from "@/lib/server/platform/process";
import { isContainerRuntime } from "@/lib/server/modules/system/update-service";

const TOOLS = ["docker", "pg_dump", "psql", "tar", "systemctl", "systemd-run"] as const;
const KNOWN_DISTROS = new Set(["debian", "ubuntu", "raspbian", "fedora", "arch", "linuxmint", "alpine", "opensuse-leap", "opensuse-tumbleweed", "rocky", "almalinux", "centos", "rhel"]);
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-(?:beta|alpha|rc)\.\d{1,5})?$/;
const DISTRO_VERSION = /^\d{1,4}(?:\.\d{1,4}){0,2}$/;

/** A purpose-built public bug-report attachment, not a redaction of raw logs.
 * It never reads the database, network interfaces, environment files or logs.
 * Tool probes expose availability only, never executable paths or output.
 */
export async function createDiagnosticReport() {
  const container = isContainerRuntime();
  const hostSystem = container ? null : parseOsRelease(await readFile("/etc/os-release", "utf8").catch(() => ""));
  const distro = hostSystem?.distro && KNOWN_DISTROS.has(hostSystem.distro) ? hostSystem.distro : null;
  const distroVersion = distro && hostSystem?.distroVersion && DISTRO_VERSION.test(hostSystem.distroVersion)
    ? hostSystem.distroVersion : null;
  const version = process.env.NEXT_PUBLIC_APP_VERSION ?? "";
  const available = await Promise.all(TOOLS.map(async (tool) => [tool, await isAvailable(tool)] as const));

  return {
    reportVersion: 1,
    homeioVersion: VERSION.test(version) ? version : "unknown",
    deployment: container ? "docker" : process.env.NODE_ENV === "development" ? "development" : "host",
    platform: process.platform,
    architecture: process.arch,
    distribution: distro,
    distributionVersion: distroVersion,
    availableTools: Object.fromEntries(available),
  };
}
