import "server-only";

import { readdir, readFile, stat } from "node:fs/promises";
import os from "node:os";
import type { ProcessInfo, ProcessListResponse } from "@/lib/shared/contracts/processes";
import { serverEnv } from "@/lib/server/env";
import { createDemoProcessList } from "@/lib/server/modules/system/process-demo";
import { isContainerRuntime } from "@/lib/server/modules/system/update-service";

/** Command lines longer than this are cut; nobody reads past it in a list. */
const COMMAND_MAX_LENGTH = 240;
/** A reading older than this is too old to measure CPU against. */
const MAX_SAMPLE_GAP_MS = 60_000;
/** With no recent reading, wait this long for a second one so CPU is measured. */
const WARMUP_MS = 500;
/** Readings closer than this are served from the last result. */
const REUSE_MS = 1_000;
/** A process can exec, rename itself, change user or move cgroup: re-read its details this often. */
const DETAILS_TTL_MS = 30_000;
/** PF_KTHREAD in the flags field of /proc/<pid>/stat. */
const PF_KTHREAD = 0x00200000;

export type ProcStat = {
  pid: number;
  name: string;
  state: string;
  ppid: number;
  /** utime + stime, in clock ticks. */
  cpuTicks: number;
  threads: number;
  /** Start time after boot, in clock ticks; with pid it names one process for good. */
  startTicks: number;
  rssPages: number;
  /** A kernel thread (PF_KTHREAD), whatever its pid inside a namespace. */
  kernelThread: boolean;
};

/**
 * Parses /proc/<pid>/stat. The name sits in parentheses and may hold spaces
 * or parentheses itself, so the fields are counted from the last ")".
 */
export function parseProcStat(text: string): ProcStat | null {
  const open = text.indexOf("(");
  const close = text.lastIndexOf(")");
  if (open < 0 || close < open) return null;
  const pid = Number(text.slice(0, open).trim());
  const rest = text.slice(close + 2).trim().split(/\s+/);
  // rest[0] is field 3 (state); field n is rest[n - 3].
  if (!Number.isInteger(pid) || rest.length < 22) return null;
  const field = (n: number) => Number(rest[n - 3]);
  const values = {
    ppid: field(4),
    flags: field(9),
    utime: field(14),
    stime: field(15),
    threads: field(20),
    startTicks: field(22),
    rssPages: field(24),
  };
  if (Object.values(values).some((value) => !Number.isFinite(value))) return null;

  return {
    pid,
    name: text.slice(open + 1, close),
    state: rest[0] ?? "?",
    ppid: values.ppid,
    cpuTicks: values.utime + values.stime,
    threads: values.threads,
    startTicks: values.startTicks,
    rssPages: Math.max(0, values.rssPages),
    // flags is an unsigned 32-bit value; bitwise ops in JS are 32-bit signed.
    kernelThread: (values.flags & PF_KTHREAD) !== 0,
  };
}

/** Total CPU time in ticks over all cores, from the "cpu" line of /proc/stat. */
export function parseTotalCpuTicks(text: string): number | null {
  const line = text.split("\n").find((l) => l.startsWith("cpu "));
  if (!line) return null;
  // user nice system idle iowait irq softirq steal; guest time is already in user.
  const values = line.trim().split(/\s+/).slice(1, 9).map(Number);
  if (values.length < 4 || values.some((v) => !Number.isFinite(v))) return null;
  return values.reduce((sum, v) => sum + v, 0);
}

/** The Docker container a process runs in, from /proc/<pid>/cgroup (v1 and v2, cgroupfs and systemd). */
export function parseContainerId(text: string): string | null {
  const match = text.match(/(?:docker[-/]|\/docker\/|containerd\/|cri-containerd-)([0-9a-f]{64})/);
  return match?.[1] ?? null;
}

/** NUL-separated arguments to one line, cut to a readable length. */
export function formatCommandLine(raw: string): string {
  const line = raw.replace(/\0+$/, "").replace(/\0/g, " ").trim();
  return line.length > COMMAND_MAX_LENGTH ? `${line.slice(0, COMMAND_MAX_LENGTH - 1)}…` : line;
}

/** uid → login name, from /etc/passwd. */
export function parsePasswd(text: string): Map<number, string> {
  const users = new Map<number, string>();
  for (const line of text.split("\n")) {
    const [name, , uid] = line.split(":");
    const id = Number(uid);
    if (name && uid !== undefined && Number.isInteger(id) && !users.has(id)) users.set(id, name);
  }
  return users;
}

/**
 * Memory page size. Node has no sysconf, so it is the ratio of our own RSS
 * in kB (/proc/self/status) to the same RSS in pages (/proc/self/statm),
 * snapped to a real page size: 4 KiB on x86, 4 or 16 KiB on ARM (Raspberry Pi 5).
 */
export function pageSizeFromSelf(statusText: string, statmText: string): number {
  const rssKb = Number(statusText.match(/^VmRSS:\s+(\d+)\s+kB/m)?.[1]);
  const rssPages = Number(statmText.trim().split(/\s+/)[1]);
  if (!(rssKb > 0) || !(rssPages > 0)) return 4096;
  const ratio = (rssKb * 1024) / rssPages;
  return [4096, 16384, 65536].reduce((best, size) =>
    Math.abs(size - ratio) < Math.abs(best - ratio) ? size : best,
  );
}

export type ProcessDetails = { command: string; uid: number; containerId: string | null };

export type ProcSample = {
  at: number;
  totalCpuTicks: number;
  stats: ProcStat[];
};

/**
 * Turns two readings into the list `top` would show. CPU is each process's
 * share of all the CPU time that passed between them, so the shares add up
 * to the machine's own load. A process that started in between is measured
 * from its start.
 */
export function buildProcessList(input: {
  previous: ProcSample | null;
  current: ProcSample;
  details: Map<number, ProcessDetails>;
  users: Map<number, string>;
  pageSize: number;
  memoryTotalBytes: number;
}): { processes: ProcessInfo[]; totals: ProcessListResponse["totals"] } {
  const { previous, current, details, users, pageSize, memoryTotalBytes } = input;
  const before = new Map(previous?.stats.map((s) => [s.pid, s]) ?? []);
  const elapsedTicks = previous ? current.totalCpuTicks - previous.totalCpuTicks : 0;

  const processes = current.stats.map((s): ProcessInfo => {
    const old = before.get(s.pid);
    const sameProcess = old && old.startTicks === s.startTicks;
    const usedTicks = sameProcess ? s.cpuTicks - old.cpuTicks : previous ? s.cpuTicks : 0;
    const cpuPercent =
      elapsedTicks > 0 && usedTicks > 0 ? Math.min(100, (usedTicks / elapsedTicks) * 100) : 0;
    const memoryBytes = s.rssPages * pageSize;
    const info = details.get(s.pid);
    const uid = info?.uid ?? -1;

    return {
      pid: s.pid,
      ppid: s.ppid,
      name: s.name,
      command: info?.command ?? "",
      user: uid < 0 ? "?" : (users.get(uid) ?? String(uid)),
      state: s.state,
      threads: s.threads,
      cpuPercent: Math.round(cpuPercent * 100) / 100,
      memoryBytes,
      memoryPercent:
        memoryTotalBytes > 0 ? Math.round((memoryBytes / memoryTotalBytes) * 10_000) / 100 : 0,
      containerId: info?.containerId ?? null,
      kernelThread: s.kernelThread,
    };
  });

  const totals = processes.reduce(
    (sum, p) => ({
      processes: sum.processes + 1,
      running: sum.running + (p.state === "R" ? 1 : 0),
      threads: sum.threads + p.threads,
      cpuPercent: sum.cpuPercent + p.cpuPercent,
      memoryBytes: sum.memoryBytes + p.memoryBytes,
    }),
    { processes: 0, running: 0, threads: 0, cpuPercent: 0, memoryBytes: 0 },
  );
  totals.cpuPercent = Math.min(100, Math.round(totals.cpuPercent * 100) / 100);

  return { processes, totals };
}

/**
 * Whether the list is limited to Homeio's own container. Kernel threads are
 * visible only from the host's PID namespace, so a container that shares it
 * (`pid: host`) sees them and is not limited.
 */
export function seesOnlyItsContainer(inContainer: boolean, stats: ProcStat[]): boolean {
  return inContainer && !stats.some((s) => s.kernelThread);
}

// ── Reading /proc ─────────────────────────────────────────────────────────────

const PROC = "/proc";
/** Files open at once while reading /proc, so a busy server never runs out of descriptors. */
const READ_CONCURRENCY = 32;

/** Like Promise.all over items.map(fn), with at most `limit` calls in flight. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

async function readSample(): Promise<ProcSample | null> {
  const [statText, entries] = await Promise.all([
    readText(`${PROC}/stat`),
    readdir(PROC).catch(() => null),
  ]);
  const totalCpuTicks = statText ? parseTotalCpuTicks(statText) : null;
  if (totalCpuTicks === null || !entries) return null;

  const pids = entries.filter((entry) => /^\d+$/.test(entry));
  const stats = await mapLimit(pids, READ_CONCURRENCY, async (pid) => {
    // A process can exit between readdir and here; it is simply left out.
    const text = await readText(`${PROC}/${pid}/stat`);
    return text ? parseProcStat(text) : null;
  });

  return { at: Date.now(), totalCpuTicks, stats: stats.filter((s): s is ProcStat => s !== null) };
}

type DetailsCacheEntry = ProcessDetails & { startTicks: number; readAt: number };

/** Command line, owner and container rarely change, so each is re-read only every DETAILS_TTL_MS. */
const detailsCache = new Map<number, DetailsCacheEntry>();

async function readDetails(stats: ProcStat[]): Promise<Map<number, ProcessDetails>> {
  const alive = new Set(stats.map((s) => s.pid));
  for (const pid of detailsCache.keys()) if (!alive.has(pid)) detailsCache.delete(pid);

  await mapLimit(stats, READ_CONCURRENCY, async (s) => {
    const cached = detailsCache.get(s.pid);
    if (cached && cached.startTicks === s.startTicks && Date.now() - cached.readAt < DETAILS_TTL_MS) return;
    const [cmdline, cgroup, owner] = await Promise.all([
      readText(`${PROC}/${s.pid}/cmdline`),
      readText(`${PROC}/${s.pid}/cgroup`),
      stat(`${PROC}/${s.pid}`).catch(() => null),
    ]);
    // The pid may have been reused while we read: keep the details only if
    // they still belong to the process we sampled.
    const after = await readText(`${PROC}/${s.pid}/stat`);
    if (!after || parseProcStat(after)?.startTicks !== s.startTicks) {
      detailsCache.delete(s.pid);
      return;
    }
    detailsCache.set(s.pid, {
      startTicks: s.startTicks,
      readAt: Date.now(),
      command: cmdline ? formatCommandLine(cmdline) : "",
      uid: owner?.uid ?? -1,
      containerId: cgroup ? parseContainerId(cgroup) : null,
    });
  });

  return detailsCache;
}

let users: { map: Map<number, string>; at: number } | null = null;
async function readUsers(): Promise<Map<number, string>> {
  // New accounts are rare; re-read every few minutes.
  if (users && Date.now() - users.at < 300_000) return users.map;
  const text = await readText("/etc/passwd");
  users = { map: text ? parsePasswd(text) : new Map(), at: Date.now() };
  return users.map;
}

let pageSize: number | null = null;
async function readPageSize(): Promise<number> {
  if (pageSize !== null) return pageSize;
  const [status, statm] = await Promise.all([
    readText(`${PROC}/self/status`),
    readText(`${PROC}/self/statm`),
  ]);
  pageSize = status && statm ? pageSizeFromSelf(status, statm) : 4096;
  return pageSize;
}

let lastSample: ProcSample | null = null;
let lastResult: ProcessListResponse | null = null;
let inFlight: Promise<ProcessListResponse> | null = null;

function unavailable(reason: string): ProcessListResponse {
  return {
    available: false,
    unavailableReason: reason,
    inContainer: false,
    sampledAt: new Date().toISOString(),
    cpuCount: os.cpus().length,
    memoryTotalBytes: os.totalmem(),
    totals: { processes: 0, running: 0, threads: 0, cpuPercent: 0, memoryBytes: 0 },
    processes: [],
  };
}

async function collect(): Promise<ProcessListResponse> {
  if (process.platform !== "linux") {
    return unavailable("The process list needs Linux; this server runs on " + process.platform + ".");
  }

  let previous = lastSample && Date.now() - lastSample.at <= MAX_SAMPLE_GAP_MS ? lastSample : null;
  let current = await readSample();
  if (!current) return unavailable("Could not read /proc on this server.");
  if (!previous) {
    // First look in a while: take a second reading so CPU has something to compare.
    previous = current;
    await new Promise((resolve) => setTimeout(resolve, WARMUP_MS));
    current = (await readSample()) ?? current;
  }
  lastSample = current;

  const [details, userMap, size] = await Promise.all([
    readDetails(current.stats),
    readUsers(),
    readPageSize(),
  ]);
  const memoryTotalBytes = os.totalmem();
  const { processes, totals } = buildProcessList({
    previous,
    current,
    details,
    users: userMap,
    pageSize: size,
    memoryTotalBytes,
  });

  return {
    available: true,
    unavailableReason: null,
    inContainer: seesOnlyItsContainer(isContainerRuntime(), current.stats),
    sampledAt: new Date(current.at).toISOString(),
    cpuCount: os.cpus().length,
    memoryTotalBytes,
    totals,
    processes,
  };
}

/** Every process on the server with its CPU and memory use. Callers share one reading per second. */
export async function getProcessList(): Promise<ProcessListResponse> {
  if (serverEnv.DEMO_MODE) return createDemoProcessList();
  if (lastResult && Date.now() - Date.parse(lastResult.sampledAt) < REUSE_MS) return lastResult;
  inFlight ??= collect()
    .then((result) => {
      lastResult = result;
      return result;
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}
