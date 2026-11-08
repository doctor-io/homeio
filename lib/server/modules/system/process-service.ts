import "server-only";
import si from "systeminformation";
import { isContainerRuntime } from "@/lib/server/modules/system/update-service";
import type { HostProcessList } from "@/lib/shared/contracts/system";

/** The table shows the busiest; nobody scrolls through 400 kernel threads. */
const MAX_ROWS = 150;

/** Processes on the host (only Homeio's own inside the Docker image), busiest first. */
export async function listHostProcesses(): Promise<HostProcessList> {
  const data = await si.processes();
  const processes = data.list
    .map((process) => ({
      pid: process.pid,
      name: process.name,
      command: [process.path && !process.command.startsWith("/") ? `${process.path}/${process.command}` : process.command, process.params]
        .filter(Boolean)
        .join(" ")
        .trim(),
      user: process.user || null,
      state: process.state || null,
      cpu: Number.isFinite(process.cpu) ? Math.max(0, process.cpu) : 0,
      memoryBytes: Number.isFinite(process.memRss) ? process.memRss * 1024 : 0,
      startedAt: process.started || null,
    }))
    .sort((a, b) => b.cpu - a.cpu || b.memoryBytes - a.memoryBytes)
    .slice(0, MAX_ROWS);
  return { total: data.all, running: data.running, processes, containerOnly: isContainerRuntime() };
}
