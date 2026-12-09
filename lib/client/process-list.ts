import type { ProcessInfo } from "@/lib/shared/contracts/processes";

export type ProcessSortKey = "name" | "pid" | "user" | "cpu" | "memory" | "threads" | "state";
export type SortDirection = "asc" | "desc";

/** Numbers start high-to-low (the busiest first); words start A-Z. */
export function defaultSortDirection(key: ProcessSortKey): SortDirection {
  return key === "name" || key === "user" || key === "pid" || key === "state" ? "asc" : "desc";
}

const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

function compare(a: ProcessInfo, b: ProcessInfo, key: ProcessSortKey): number {
  switch (key) {
    case "name":
      return collator.compare(a.name, b.name);
    case "user":
      return collator.compare(a.user, b.user);
    case "pid":
      return a.pid - b.pid;
    case "cpu":
      return a.cpuPercent - b.cpuPercent;
    case "memory":
      return a.memoryBytes - b.memoryBytes;
    case "threads":
      return a.threads - b.threads;
    case "state":
      return collator.compare(processStateLabel(a.state), processStateLabel(b.state));
  }
}

/** A stable order: ties fall back to memory, then pid, so rows don't jump between readings. */
export function sortProcesses(
  processes: ProcessInfo[],
  key: ProcessSortKey,
  direction: SortDirection,
): ProcessInfo[] {
  const sign = direction === "asc" ? 1 : -1;
  return [...processes].sort(
    (a, b) =>
      sign * compare(a, b, key) ||
      b.memoryBytes - a.memoryBytes ||
      a.pid - b.pid,
  );
}

export type ProcessFilter = {
  query: string;
  showKernelThreads: boolean;
  /** Container id → name, so a search for an app finds its processes. */
  containerNames?: Map<string, string>;
};

export function filterProcesses(processes: ProcessInfo[], filter: ProcessFilter): ProcessInfo[] {
  const q = filter.query.trim().toLowerCase();
  return processes.filter((p) => {
    if (!filter.showKernelThreads && p.kernelThread) return false;
    if (!q) return true;
    const container = p.containerId ? filter.containerNames?.get(p.containerId) : undefined;
    return (
      p.name.toLowerCase().includes(q) ||
      p.command.toLowerCase().includes(q) ||
      p.user.toLowerCase().includes(q) ||
      String(p.pid) === q ||
      (container?.toLowerCase().includes(q) ?? false)
    );
  });
}

/** Docker reports full ids; cgroups do too. Keyed by the full id. */
export function containerNamesById(containers: { id: string; name: string }[]): Map<string, string> {
  return new Map(containers.map((c) => [c.id, c.name.replace(/^\//, "")]));
}

const STATE_LABELS: Record<string, string> = {
  R: "Running",
  S: "Sleeping",
  D: "Waiting on disk",
  Z: "Zombie",
  T: "Stopped",
  t: "Traced",
  I: "Idle",
  X: "Dead",
  P: "Parked",
};

export function processStateLabel(state: string): string {
  return STATE_LABELS[state] ?? state;
}

export function formatCpuPercent(value: number): string {
  if (value > 0 && value < 0.1) return "<0.1%";
  return `${value.toFixed(1)}%`;
}
