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
      fix: "Use a machine/VM with at least 2 CPU cores.",
    },
    {
      id: "ram", label: "Memory (RAM)",
      ok: input.ramBytes >= HA_MIN_SPEC.ramBytes,
      required: `at least ${gib(HA_MIN_SPEC.ramBytes)}`,
      actual: gib(input.ramBytes),
      fix: "Add RAM or use a bigger machine/VM (2 GiB minimum, 4 GiB recommended).",
    },
    {
      id: "storage", label: "Free storage",
      ok: input.freeBytes !== null && input.freeBytes >= requiredFree,
      required: `at least ${gib(requiredFree)} free${input.workloadBytes ? " (primary workload + headroom)" : ""}`,
      actual: input.freeBytes === null ? "could not measure" : `${gib(input.freeBytes)} free`,
      fix: "Free up disk space or attach a larger volume for HA data.",
    },
    {
      id: "inodes", label: "Free inodes",
      ok: input.freeInodes === null || input.freeInodes >= HA_MIN_SPEC.freeInodes,
      required: `at least ${HA_MIN_SPEC.freeInodes.toLocaleString()} free`,
      actual: input.freeInodes === null ? "not reported by this filesystem" : `${input.freeInodes.toLocaleString()} free`,
      fix: "The filesystem is running out of inodes; use a larger/fresh volume.",
    },
    {
      id: "arch", label: "CPU architecture",
      ok: (HA_MIN_SPEC.architectures as readonly string[]).includes(input.architecture),
      required: "x64 or arm64",
      actual: input.architecture,
      fix: "HA needs a 64-bit x64 or arm64 machine.",
    },
    {
      id: "platform", label: "Operating system",
      ok: input.platform === "linux",
      required: "Linux",
      actual: input.platform,
      fix: "Run Homeio HA on Linux (a Linux VM is fine).",
    },
    {
      id: "docker", label: "Docker engine",
      ok: input.dockerApi !== null,
      required: "this node's own Docker daemon reachable",
      actual: input.dockerApi ? `Docker API ${input.dockerApi}` : "not reachable (no socket)",
      fix: "Each node needs its own Docker daemon for fencing — never share one host socket between nodes. In the lab use compose.ha-test.yml (Docker-in-Docker per node).",
    },
    {
      id: "filesystem", label: "Filesystem",
      ok: input.caseSensitiveFs !== false,
      required: "local, persistent, case-sensitive, Unix ownership",
      actual: input.caseSensitiveFs === null ? "not probed" : input.caseSensitiveFs ? "case-sensitive" : "case-insensitive",
      fix: "Put HA data on a local Linux filesystem (ext4/xfs/btrfs), not a case-insensitive or network share.",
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
