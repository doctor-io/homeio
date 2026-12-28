import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { expect, it, vi } from "vitest";

const { requestMock, socket } = vi.hoisted(() => ({
  requestMock: vi.fn(),
  socket: "/var/run/docker.sock",
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/env", () => ({ serverEnv: { DOCKER_SOCKET_PATH: socket } }));
vi.mock("node:http", async (importOriginal) => ({
  ...await importOriginal<typeof import("node:http")>(),
  request: requestMock,
}));

import { getAllContainersStats } from "@/lib/server/modules/docker/stats";

const cpu = { cpu_usage: { total_usage: 0 } };

// Exercise the actual Docker HTTP response parser and stats calculation with a
// readable response stream, without depending on host Unix-socket permissions.
it("counts a stopped container as using no memory (AdGuard Home showed NaN MB)", async () => {
  requestMock.mockImplementation((options, callback) => {
    expect(options.socketPath).toBe(socket);
    const url = options.path as string;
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
    const req = new EventEmitter() as EventEmitter & { end: () => void };
    req.end = () => queueMicrotask(() => callback(Object.assign(Readable.from([JSON.stringify(body)]), { statusCode: 200 })));
    return req;
  });
  const { containers, daemonAvailable } = await getAllContainersStats();
  expect(daemonAvailable).toBe(true);
  expect(containers.map((c) => [c.name, c.memoryUsed, c.memoryLimit, c.memoryPercent])).toEqual([
    ["adguard-home", 12_000_000, 48_000_000, 25],
    ["adguard-home-setup", 0, 0, 0],
  ]);
  expect(requestMock.mock.calls.map(([options]) => options.path)).toEqual(expect.arrayContaining([
    expect.stringContaining("/containers/json"),
    expect.stringContaining("/containers/up/stats"),
    expect.stringContaining("/containers/done/stats"),
  ]));
});
