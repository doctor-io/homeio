import { createServer, type Server } from "node:http";
import { rmSync } from "node:fs";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

const socket = vi.hoisted(() => `/tmp/homeio-stats-test-${process.pid}.sock`);
vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/env", () => ({ serverEnv: { DOCKER_SOCKET_PATH: socket } }));

import { getAllContainersStats } from "@/lib/server/modules/docker/stats";

const cpu = { cpu_usage: { total_usage: 0 } };
let server: Server;

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = req.url ?? "";
    const body = url.startsWith("/containers/json")
      ? [
          { Id: "up", Names: ["/adguard-home"], State: "running", Status: "Up 1 minute" },
          { Id: "done", Names: ["/adguard-home-setup"], State: "exited", Status: "Exited (0)" },
        ]
      : {
          cpu_stats: cpu,
          precpu_stats: cpu,
          blkio_stats: {},
          memory_stats: url.includes("/up/") ? { usage: 12_000_000, limit: 48_000_000 } : {},
        };
    res.end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(socket, resolve));
});

afterAll(() => {
  server.close();
  rmSync(socket, { force: true });
});

it("counts a stopped container as using no memory (AdGuard Home showed NaN MB)", async () => {
  const { containers } = await getAllContainersStats();
  expect(containers.map((c) => [c.name, c.memoryUsed, c.memoryLimit, c.memoryPercent])).toEqual([
    ["adguard-home", 12_000_000, 48_000_000, 25],
    ["adguard-home-setup", 0, 0, 0],
  ]);
});
