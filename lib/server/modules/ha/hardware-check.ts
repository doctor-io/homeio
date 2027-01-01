import "server-only";

import { cpus, totalmem } from "node:os";
import { statfs } from "node:fs/promises";

/** Minimum-spec gate checked BEFORE joining/admission so an underpowered
 * node fails early with per-item reasons, never mid-setup. Absolute
 * minimums plus (when known) the primary's workload size. */
export const HA_MIN_SPEC = {
  cpuCores: 2,
  ramBytes: 2 * 1024 ** 3,
  freeBytes: 2 * 1024 ** 3,
  freeInodes: 100_000,
  architectures: ["x64", "arm64"] as const,
};

export type HaHardwareItem = {
  id: string;
  label: string;
  ok: boolean;
  required: string;
  actual: string;
  fix?: string;
};

export type HaHardwareInput = {
  cpuCores: number;
  ramBytes: number;
  freeBytes: number | null;
  freeInodes: number | null;
  architecture: string;
  platform: string;
  dockerApi: string | null;
  caseSensitiveFs: boolean | null;
  /** Primary workload bytes the standby must hold, when known. */
  workloadBytes?: number;
};

const gib = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GiB`;

export function assessHardware(
  input: HaHardwareInput & { minFreeBytes?: number },
): { ok: boolean; items: HaHardwareItem[] } {
  const requiredFree = Math.max(input.minFreeBytes ?? HA_MIN_SPEC.freeBytes, input.workloadBytes ?? 0);
  const items: HaHardwareItem[] = [
    {
      id: "cpu", label: "CPU cores",
      ok: input.cpuCores >= HA_MIN_SPEC.cpuCores,
      required: `at least ${HA_MIN_SPEC.cpuCores} cores`,
      actual: `${input.cpuCores} core${input.cpuCores === 1 ? "" : "s"}`,
      fix: "Use a computer with at least 2 CPU cores.",
    },
    {
      id: "ram", label: "Memory (RAM)",
      ok: input.ramBytes >= HA_MIN_SPEC.ramBytes,
      required: `at least ${gib(HA_MIN_SPEC.ramBytes)}`,
      actual: gib(input.ramBytes),
      fix: "Add memory or use a stronger computer (2 GiB minimum, 4 GiB recommended).",
    },
    {
      id: "storage", label: "Free storage",
      ok: input.freeBytes !== null && input.freeBytes >= requiredFree,
      required: `at least ${gib(requiredFree)} free${input.workloadBytes ? " (enough for the main computer's data, with room to spare)" : ""}`,
      actual: input.freeBytes === null ? "could not measure" : `${gib(input.freeBytes)} free`,
      fix: "Free up disk space or add a larger disk for backup-computer data.",
    },
    {
      id: "inodes", label: "Free file slots",
      ok: input.freeInodes === null || input.freeInodes >= HA_MIN_SPEC.freeInodes,
      required: `at least ${HA_MIN_SPEC.freeInodes.toLocaleString()} free`,
      actual: input.freeInodes === null ? "not reported by this disk" : `${input.freeInodes.toLocaleString()} free`,
      fix: "This disk is running out of file slots. Use a larger or fresh disk.",
    },
    {
      id: "arch", label: "CPU architecture",
      ok: (HA_MIN_SPEC.architectures as readonly string[]).includes(input.architecture),
      required: "x64 or arm64",
      actual: input.architecture,
      fix: "Backup computer needs a 64-bit x64 or arm64 computer.",
    },
    {
      id: "platform", label: "Operating system",
      ok: input.platform === "linux",
      required: "Linux",
      actual: input.platform,
      fix: "Run Homeio on Linux (a Linux virtual computer is fine).",
    },
    {
      id: "docker", label: "Docker",
      ok: input.dockerApi !== null,
      required: "this computer's own Docker reachable",
      actual: input.dockerApi ? `Docker ${input.dockerApi}` : "not reachable",
      fix: "Each computer must control its own Docker. Never share one Docker between the two computers. In the test lab, use compose.ha-test.yml, which gives each computer its own Docker.",
    },
    {
      id: "filesystem", label: "Disk format",
      ok: input.caseSensitiveFs !== false,
      required: "a local Linux disk that keeps files after restart",
      actual: input.caseSensitiveFs === null ? "could not check" : input.caseSensitiveFs ? "suitable" : "not suitable",
      fix: "Put backup-computer data on a local Linux disk (ext4, xfs or btrfs), not a network share.",
    },
  ];
  return { ok: items.every(item => item.ok), items };
}

async function probeCaseSensitive(root: string): Promise<boolean | null> {
  const { writeFile, readdir, rm, mkdir } = await import("node:fs/promises");
  const dir = `${root}/.ha-case-probe-${process.pid}`;
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeFile(`${dir}/CaseProbe`, "a");
    await writeFile(`${dir}/caseprobe`, "b");
    const names = await readdir(dir);
    return names.includes("CaseProbe") && names.includes("caseprobe");
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function collectHardwareCheck(options: {
  storageRoot: string;
  dockerApi: string | null;
  workloadBytes?: number;
  minFreeBytes?: number;
}): Promise<{ ok: boolean; items: HaHardwareItem[] }> {
  let freeBytes: number | null = null;
  let freeInodes: number | null = null;
  try {
    const stats = await statfs(options.storageRoot);
    freeBytes = Number(stats.bavail) * Number(stats.bsize);
    freeInodes = Number(stats.ffree) > 0 ? Number(stats.ffree) : null;
  } catch { /* reported as unmeasurable */ }
  return assessHardware({
    cpuCores: cpus().length,
    ramBytes: totalmem(),
    freeBytes,
    freeInodes,
    architecture: process.arch,
    platform: process.platform,
    dockerApi: options.dockerApi,
    caseSensitiveFs: await probeCaseSensitive(options.storageRoot),
    workloadBytes: options.workloadBytes,
    minFreeBytes: options.minFreeBytes,
  });
}
