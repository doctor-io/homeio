import { describe, expect, it } from "vitest";
import {
  containerNamesById,
  defaultSortDirection,
  filterProcesses,
  formatCpuPercent,
  processStateLabel,
  sortProcesses,
} from "@/lib/client/process-list";
import type { ProcessInfo } from "@/lib/shared/contracts/processes";

function proc(pid: number, overrides: Partial<ProcessInfo> = {}): ProcessInfo {
  return {
    pid,
    ppid: 1,
    name: `p${pid}`,
    command: "",
    user: "root",
    state: "S",
    threads: 1,
    cpuPercent: 0,
    memoryBytes: 0,
    memoryPercent: 0,
    containerId: null,
    kernelThread: false,
    ...overrides,
  };
}

const list = [
  proc(3, { name: "postgres", cpuPercent: 5, memoryBytes: 300, user: "postgres", containerId: "abc" }),
  proc(1, { name: "systemd", cpuPercent: 0.5, memoryBytes: 900 }),
  proc(20, { name: "kworker/0:1", kernelThread: true, cpuPercent: 9 }),
  proc(7, { name: "node", command: "node server.js", cpuPercent: 5, memoryBytes: 500, user: "homeio" }),
];

describe("process list helpers", () => {
  it("sorts the busiest first and breaks ties by memory", () => {
    expect(sortProcesses(list, "cpu", "desc").map((p) => p.pid)).toEqual([20, 7, 3, 1]);
    expect(sortProcesses(list, "memory", "desc").map((p) => p.pid)).toEqual([1, 7, 3, 20]);
    expect(sortProcesses(list, "name", "asc").map((p) => p.name)).toEqual(["kworker/0:1", "node", "postgres", "systemd"]);
    expect(sortProcesses(list, "pid", "desc").map((p) => p.pid)).toEqual([20, 7, 3, 1]);
    const states = [proc(1, { state: "S" }), proc(2, { state: "R" }), proc(3, { state: "D" })];
    expect(sortProcesses(states, "state", "asc").map((p) => p.state)).toEqual(["R", "S", "D"]);
  });

  it("starts numbers high-to-low and words A-Z", () => {
    expect(defaultSortDirection("cpu")).toBe("desc");
    expect(defaultSortDirection("memory")).toBe("desc");
    expect(defaultSortDirection("name")).toBe("asc");
  });

  it("hides kernel threads unless asked and searches name, command, user, pid and container", () => {
    const names = containerNamesById([{ id: "abc", name: "/immich_postgres" }]);
    const ids = (query: string, showKernelThreads = false) =>
      filterProcesses(list, { query, showKernelThreads, containerNames: names }).map((p) => p.pid);

    expect(ids("")).toEqual([3, 1, 7]);
    expect(ids("", true)).toEqual([3, 1, 20, 7]);
    expect(ids("server.js")).toEqual([7]);
    expect(ids("HOMEIO")).toEqual([7]);
    expect(ids("immich")).toEqual([3]);
    expect(ids("1")).toEqual([1]);
  });

  it("names states and formats tiny CPU shares", () => {
    expect(processStateLabel("R")).toBe("Running");
    expect(processStateLabel("?")).toBe("?");
    expect(formatCpuPercent(0)).toBe("0.0%");
    expect(formatCpuPercent(0.04)).toBe("<0.1%");
    expect(formatCpuPercent(12.345)).toBe("12.3%");
  });
});
