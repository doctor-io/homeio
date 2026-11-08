import { beforeEach, describe, expect, it, vi } from "vitest";

const { processesMock } = vi.hoisted(() => ({ processesMock: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("systeminformation", () => ({ default: { processes: processesMock } }));
vi.mock("@/lib/server/modules/system/update-service", () => ({ isContainerRuntime: () => false }));

import { listHostProcesses } from "@/lib/server/modules/system/process-service";

function proc(pid: number, cpu: number, memRss: number, extra: Record<string, unknown> = {}) {
  return { pid, name: `p${pid}`, command: `p${pid}`, params: "", path: "", user: "root", state: "sleeping", cpu, memRss, started: "2026-11-08 20:00:00", ...extra };
}

describe("listHostProcesses", () => {
  beforeEach(() => processesMock.mockReset());

  it("sorts busiest first, caps the rows and reports memory in bytes", async () => {
    const list = Array.from({ length: 200 }, (_, i) => proc(i + 1, 0, i));
    list.push(proc(999, 42.5, 2048, { command: "/usr/bin/node", params: "server.js" }));
    processesMock.mockResolvedValue({ all: 201, running: 3, list });

    const result = await listHostProcesses();

    expect(result.total).toBe(201);
    expect(result.processes).toHaveLength(150);
    expect(result.processes[0]).toMatchObject({ pid: 999, cpu: 42.5, memoryBytes: 2048 * 1024, command: "/usr/bin/node server.js" });
    // Same CPU: more memory first.
    expect(result.processes[1]!.pid).toBe(200);
    expect(result.containerOnly).toBe(false);
  });
});
