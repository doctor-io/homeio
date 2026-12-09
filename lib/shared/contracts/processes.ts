/** One process on the server, as `top` would list it. */
export type ProcessInfo = {
  pid: number;
  /** Parent process id; 0 for the init process. */
  ppid: number;
  /** Short name from the kernel (at most 15 characters), e.g. "postgres". */
  name: string;
  /** Full command line, cut to a readable length; empty for kernel threads. */
  command: string;
  /** Login name of the owner, or the numeric uid when it has no name. */
  user: string;
  /** Kernel state letter: R running, S sleeping, D disk wait, Z zombie, T stopped, I idle. */
  state: string;
  threads: number;
  /** Share of the whole machine's CPU time since the last reading, 0-100. */
  cpuPercent: number;
  /** Resident memory (RSS) in bytes. */
  memoryBytes: number;
  /** Resident memory as a share of the machine's total memory, 0-100. */
  memoryPercent: number;
  /** Full id of the Docker container the process runs in, when it runs in one. */
  containerId: string | null;
  /** A kernel thread, with no command line and no memory of its own. */
  kernelThread: boolean;
};

export type ProcessTotals = {
  processes: number;
  /** Processes in state R. */
  running: number;
  threads: number;
  /** Sum of every process's CPU share, 0-100. */
  cpuPercent: number;
  /** Sum of resident memory. Shared pages count once per process, as in `top`. */
  memoryBytes: number;
};

export type ProcessListResponse = {
  /** False where the server cannot list processes (no /proc), with the reason. */
  available: boolean;
  unavailableReason: string | null;
  /** Homeio runs in a container and sees only that container's processes. */
  inContainer: boolean;
  sampledAt: string;
  cpuCount: number;
  memoryTotalBytes: number;
  totals: ProcessTotals;
  processes: ProcessInfo[];
};
