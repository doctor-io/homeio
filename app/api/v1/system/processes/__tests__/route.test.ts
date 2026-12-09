import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/server/modules/system/process-monitor", () => ({
  getProcessList: vi.fn(),
}));

import { GET } from "@/app/api/v1/system/processes/route";
import { getProcessList } from "@/lib/server/modules/system/process-monitor";
import type { ProcessListResponse } from "@/lib/shared/contracts/processes";

describe("GET /api/v1/system/processes", () => {
  it("returns the process list with no-store", async () => {
    const list: ProcessListResponse = {
      available: true,
      unavailableReason: null,
      inContainer: false,
      sampledAt: "2026-12-09T12:00:00.000Z",
      cpuCount: 4,
      memoryTotalBytes: 8_000,
      totals: { processes: 1, running: 1, threads: 3, cpuPercent: 12.5, memoryBytes: 800 },
      processes: [
        {
          pid: 42,
          ppid: 1,
          name: "node",
          command: "node server.js",
          user: "homeio",
          state: "R",
          threads: 3,
          cpuPercent: 12.5,
          memoryBytes: 800,
          memoryPercent: 10,
          containerId: null,
          kernelThread: false,
        },
      ],
    };
    vi.mocked(getProcessList).mockResolvedValueOnce(list);

    const response = await GET(new Request("http://localhost/api/v1/system/processes"));

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({ data: list });
  });
});
