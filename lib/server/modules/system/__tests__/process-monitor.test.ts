import { describe, expect, it } from "vitest";
import {
  buildProcessList,
  formatCommandLine,
  pageSizeFromSelf,
  parseContainerId,
  parsePasswd,
  parseProcStat,
  parseTotalCpuTicks,
  seesOnlyItsContainer,
  type ProcStat,
} from "@/lib/server/modules/system/process-monitor";

// Field 3 onward of a real /proc/<pid>/stat line, with utime 100, stime 50,
// 4 threads, start time 5000 and 250 resident pages.
function statLine(pid: number, name: string, overrides: { state?: string; ppid?: number; utime?: number; stime?: number; start?: number; flags?: number } = {}) {
  const { state = "S", ppid = 1, utime = 100, stime = 50, start = 5000, flags = 4194560 } = overrides;
  return `${pid} (${name}) ${state} ${ppid} ${pid} ${pid} 0 -1 ${flags} 2000 0 10 0 ${utime} ${stime} 0 0 20 0 4 0 ${start} 104857600 250 18446744073709551615 1 1 0 0 0 0 0 0 0 0 0 0 17 2 0 0 0 0 0`;
}

function proc(pid: number, overrides: Partial<ProcStat> = {}): ProcStat {
  return { pid, name: `p${pid}`, state: "S", ppid: 1, cpuTicks: 0, threads: 1, startTicks: 100, rssPages: 0, kernelThread: false, ...overrides };
}

describe("process monitor parsing", () => {
  it("reads a stat line", () => {
    expect(parseProcStat(statLine(42, "node"))).toEqual({
      pid: 42,
      name: "node",
      state: "S",
      ppid: 1,
      cpuTicks: 150,
      threads: 4,
      startTicks: 5000,
      rssPages: 250,
      kernelThread: false,
    });
  });

  it("tells kernel threads by PF_KTHREAD, not by pid", () => {
    // kthreadd's real flags: PF_KTHREAD | PF_NOFREEZE | PF_FORKNOEXEC.
    expect(parseProcStat(statLine(2, "kthreadd", { ppid: 0, flags: 2129984 }))?.kernelThread).toBe(true);
    // pid 2 inside a container is an ordinary process.
    expect(parseProcStat(statLine(2, "node", { ppid: 1 }))?.kernelThread).toBe(false);
  });

  it("knows the list is limited only when no kernel thread is visible", () => {
    expect(seesOnlyItsContainer(true, [proc(1), proc(2)])).toBe(true);
    expect(seesOnlyItsContainer(true, [proc(1), proc(2, { kernelThread: true })])).toBe(false);
    expect(seesOnlyItsContainer(false, [proc(1)])).toBe(false);
  });

  it("keeps a name with spaces and parentheses whole", () => {
    expect(parseProcStat(statLine(7, "Web Content (x)"))?.name).toBe("Web Content (x)");
    expect(parseProcStat(statLine(7, "Web Content (x)"))?.threads).toBe(4);
  });

  it("rejects a cut-off line", () => {
    expect(parseProcStat("12 (bash) S 1 12")).toBeNull();
    expect(parseProcStat("garbage")).toBeNull();
  });

  it("sums the cpu line of /proc/stat without guest time", () => {
    const text = "cpu  100 5 50 800 10 1 2 3 40 0\ncpu0 50 2 25 400 5 0 1 1 0 0\n";
    expect(parseTotalCpuTicks(text)).toBe(971);
    expect(parseTotalCpuTicks("intr 1 2 3")).toBeNull();
  });

  it("finds the Docker container in cgroup v1 and v2 paths", () => {
    const id = "a".repeat(64);
    expect(parseContainerId(`0::/system.slice/docker-${id}.scope\n`)).toBe(id);
    expect(parseContainerId(`12:memory:/docker/${id}\n`)).toBe(id);
    expect(parseContainerId("0::/user.slice/user-1000.slice/session-3.scope\n")).toBeNull();
  });

  it("joins the command line and cuts a long one", () => {
    expect(formatCommandLine("node\0server.js\0--port\x003000\0")).toBe("node server.js --port 3000");
    const long = formatCommandLine(`java\0${"-Dx=y\0".repeat(100)}`);
    expect(long.length).toBe(240);
    expect(long.endsWith("…")).toBe(true);
  });

  it("maps uids to login names", () => {
    const users = parsePasswd("root:x:0:0:root:/root:/bin/bash\nhomeio:x:1000:1000::/home/homeio:/bin/sh\n# bad\n");
    expect(users.get(0)).toBe("root");
    expect(users.get(1000)).toBe("homeio");
    expect(users.size).toBe(2);
  });

  it("derives the page size from our own RSS", () => {
    expect(pageSizeFromSelf("VmRSS:\t  40000 kB\n", "90000 10000 500 1 0 2000 0")).toBe(4096);
    expect(pageSizeFromSelf("VmRSS:\t  40000 kB\n", "90000 2500 500 1 0 2000 0")).toBe(16384);
    expect(pageSizeFromSelf("", "")).toBe(4096);
  });
});

describe("buildProcessList", () => {
  const base = {
    details: new Map([[10, { command: "postgres -D /data", uid: 70, containerId: "c".repeat(64) }]]),
    users: new Map([[70, "postgres"]]),
    pageSize: 4096,
    memoryTotalBytes: 4096 * 1000,
  };

  it("gives each process its share of the CPU time that passed", () => {
    const { processes, totals } = buildProcessList({
      ...base,
      previous: { at: 0, totalCpuTicks: 1000, stats: [proc(10, { cpuTicks: 100 }), proc(11, { cpuTicks: 50 })] },
      current: {
        at: 1000,
        totalCpuTicks: 1400,
        stats: [proc(10, { cpuTicks: 200, rssPages: 100, threads: 8, state: "R" }), proc(11, { cpuTicks: 70 })],
      },
    });

    expect(processes[0]).toMatchObject({
      pid: 10,
      command: "postgres -D /data",
      user: "postgres",
      cpuPercent: 25,
      memoryBytes: 409_600,
      memoryPercent: 10,
      containerId: "c".repeat(64),
      kernelThread: false,
    });
    expect(processes[1]).toMatchObject({ pid: 11, cpuPercent: 5, user: "?" });
    expect(totals).toEqual({ processes: 2, running: 1, threads: 9, cpuPercent: 30, memoryBytes: 409_600 });
  });

  it("measures a reused pid from its new start, and a new process from zero", () => {
    const { processes } = buildProcessList({
      ...base,
      previous: { at: 0, totalCpuTicks: 1000, stats: [proc(10, { cpuTicks: 900, startTicks: 1 })] },
      current: { at: 1000, totalCpuTicks: 1200, stats: [proc(10, { cpuTicks: 20, startTicks: 2 }), proc(12, { cpuTicks: 10 })] },
    });

    expect(processes.map((p) => p.cpuPercent)).toEqual([10, 5]);
  });

  it("shows no CPU without an earlier reading, and marks kernel threads", () => {
    const { processes } = buildProcessList({
      ...base,
      previous: null,
      current: { at: 0, totalCpuTicks: 1000, stats: [proc(2, { ppid: 0, cpuTicks: 50, kernelThread: true }), proc(30, { ppid: 2, kernelThread: true })] },
    });

    expect(processes.map((p) => p.cpuPercent)).toEqual([0, 0]);
    expect(processes.map((p) => p.kernelThread)).toEqual([true, true]);
  });
});

describe("demo process list", () => {
  it("adds up its own totals and hides nothing real", async () => {
    const { createDemoProcessList } = await import("@/lib/server/modules/system/process-demo");
    const list = createDemoProcessList(0);
    expect(list.available).toBe(true);
    expect(list.totals.processes).toBe(list.processes.length);
    expect(list.totals.memoryBytes).toBe(list.processes.reduce((s, p) => s + p.memoryBytes, 0));
    expect(new Set(list.processes.map((p) => p.pid)).size).toBe(list.processes.length);
    expect(list.processes.some((p) => p.kernelThread)).toBe(true);
  });
});

describe("mapLimit", () => {
  it("keeps order and never runs more than the limit at once", async () => {
    const { mapLimit } = await import("@/lib/server/modules/system/process-monitor");
    let running = 0;
    let peak = 0;
    const out = await mapLimit([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 5 - (n % 3)));
      running--;
      return n * 2;
    });
    expect(out).toEqual([2, 4, 6, 8, 10, 12, 14]);
    expect(peak).toBe(3);
    expect(await mapLimit([], 3, async (n: number) => n)).toEqual([]);
  });
});
