import { describe, expect, it, vi } from "vitest";
import { localDatasetEndpoint } from "../private-endpoint";
import { applyDeadlineMs, receiveCapacityCheck, waitForWorkloadOperation } from "../adapters";
import { parsePeerCheckpointStatus } from "../service";

describe("HA runtime adapters", () => {
  it("bounds live-apply by a size-scaled deadline", () => {
    expect(applyDeadlineMs(0)).toBe(30 * 60_000);
    expect(applyDeadlineMs(1024 * 1024 * 1024)).toBe(30 * 60_000 + 1024 * 1000);
    expect(applyDeadlineMs(Number.MAX_SAFE_INTEGER)).toBe(4 * 60 * 60_000);
  });

  it("binds transfer ports to the local listener and rejects missing or invalid binds", () => {
    expect(localDatasetEndpoint("127.0.0.1", 47821, 1)).toEqual({ host: "127.0.0.1", port: 47823 });
    expect(() => localDatasetEndpoint(undefined, 47821, 0)).toThrow();
    expect(() => localDatasetEndpoint("8.8.8.8", 47821, 0)).toThrow();
    expect(() => localDatasetEndpoint("127.0.0.1", 65535, 0)).toThrow();
  });

  it("requires an explicit well-formed committed remote digest and blocks pending checkpoints", () => {
    expect(parsePeerCheckpointStatus({ committedCheckpointDigest: "a".repeat(64), pending: false })).toBe("a".repeat(64));
    expect(parsePeerCheckpointStatus({ committedCheckpointDigest: null, pending: false })).toBeNull();
    expect(() => parsePeerCheckpointStatus({ committedCheckpointDigest: null, pending: true })).toThrow();
    expect(() => parsePeerCheckpointStatus({ committedCheckpointDigest: "invalid", pending: false })).toThrow();
    expect(() => parsePeerCheckpointStatus({})).toThrow();
  });

  it("checks initial disk capacity and protects the reserve without double-counting received bytes", async () => {
    const gib = 1024 ** 3;
    const summary = { digest: "a".repeat(64), bytes: 2 * gib, files: 4, entries: 5, largestFile: gib };
    const capacity = { totalBytes: 10 * gib, availableBytes: 5 * gib, availableInodes: 100, localPersistent: true };
    const signal = new AbortController().signal;
    const measure = vi.fn().mockResolvedValueOnce(capacity)
      .mockResolvedValueOnce({ ...capacity, availableBytes: 2 * gib })
      .mockResolvedValueOnce({ ...capacity, availableBytes: gib });
    const check = receiveCapacityCheck("/stage", summary, 4096, measure);
    await expect(check(signal)).resolves.toBeUndefined();
    await expect(check(signal)).resolves.toBeUndefined();
    await expect(check(signal)).rejects.toThrow();
    for (const unavailable of [
      { ...capacity, availableBytes: 2 * gib },
      { ...capacity, availableInodes: 3 },
      { ...capacity, localPersistent: false },
    ]) await expect(receiveCapacityCheck("/stage", summary, 4096, async () => unavailable)(signal)).rejects.toThrow();
    await expect(check(AbortSignal.abort())).rejects.toThrow();
  });

  it("waits for actual lifecycle completion instead of accepting a queued stop", async () => {
    const read = vi.fn().mockResolvedValueOnce({ status: "queued" })
      .mockResolvedValueOnce({ status: "running" }).mockResolvedValueOnce({ status: "success" });
    await waitForWorkloadOperation("test-op", new AbortController().signal, read, 0);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("rejects failed or missing lifecycle operations and cancelled waits", async () => {
    const signal = new AbortController().signal;
    await expect(waitForWorkloadOperation("test-op", signal, async () => ({ status: "error" }), 0)).rejects.toThrow();
    await expect(waitForWorkloadOperation("test-op", signal, async () => null, 0)).rejects.toThrow();
    await expect(waitForWorkloadOperation("test-op", AbortSignal.abort(), async () => ({ status: "success" }), 0)).rejects.toThrow();
  });
});

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fenceProtectedWorkloads, restoreProtectedWorkloadRestartPolicies,
} from "../runtime";

type FakeContainer = {
  id: string; name: string; project?: string; service?: string;
  policy: string; maxRetry?: number; running: boolean;
};

/** In-memory Docker daemon: update/stop/inspect/list plus a reboot that
 * resurrects every container whose restart policy is not "no". */
function fakeDocker(containers: FakeContainer[]) {
  const calls: string[] = [];
  const docker = async (path: string, options?: { method?: string; body?: unknown }) => {
    calls.push(`${options?.method ?? "GET"} ${path}`);
    if (path.startsWith("/containers/json")) {
      return { statusCode: 200, body: JSON.stringify(containers.map(c => ({
        Id: c.id, Names: [`/${c.name}`], State: c.running ? "running" : "exited",
        Labels: {
          ...(c.project ? { "com.docker.compose.project": c.project } : {}),
          ...(c.service ? { "com.docker.compose.service": c.service } : {}),
        },
      }))) };
    }
    const match = path.match(/^\/containers\/([^/]+)(\/json|\/update|\/stop|\/start)?/);
    const container = containers.find(c => c.id === match?.[1] || c.name === match?.[1]);
    if (!container) return { statusCode: 404, body: "{}" };
    if (match?.[2] === "/json") {
      return { statusCode: 200, body: JSON.stringify({
        Id: container.id, Name: `/${container.name}`,
        State: { Running: container.running, Status: container.running ? "running" : "exited" },
        HostConfig: { RestartPolicy: { Name: container.policy,
          MaximumRetryCount: container.maxRetry ?? 0 } },
      }) };
    }
    if (match?.[2] === "/update") {
      const policy = (options?.body as { RestartPolicy: { Name: string; MaximumRetryCount?: number } })
        .RestartPolicy;
      container.policy = policy.Name;
      container.maxRetry = policy.MaximumRetryCount ?? 0;
      return { statusCode: 200, body: "{}" };
    }
    if (match?.[2] === "/stop") {
      const was = container.running;
      container.running = false;
      return { statusCode: was ? 204 : 304, body: "" };
    }
    if (match?.[2] === "/start") {
      const was = container.running;
      container.running = true;
      return { statusCode: was ? 304 : 204, body: "" };
    }
    return { statusCode: 400, body: "{}" };
  };
  return { docker, calls,
    reboot: () => { for (const c of containers) c.running = c.policy !== "no" && c.policy !== ""; } };
}

describe("Docker restart-policy resurrection fencing", () => {
  it("disables and stops protected containers so a daemon/host reboot cannot resurrect them, sparing Homeio infra", async () => {
    const dir = await mkdtemp(join(tmpdir(), "homeio-ha-fence-"));
    try {
      const containers: FakeContainer[] = [
        { id: "a1", name: "jellyfin", project: "jellyfin", policy: "unless-stopped", running: true },
        { id: "a2", name: "vaultwarden", project: "vaultwarden", policy: "always", running: false },
        { id: "a3", name: "worker", project: "worker", policy: "on-failure", maxRetry: 5, running: true },
        { id: "h1", name: "homeio", service: "homeio", policy: "unless-stopped", running: true },
        { id: "h2", name: "homeio-db", service: "db", policy: "unless-stopped", running: true },
      ];
      const fake = fakeDocker(containers);
      const recordPath = join(dir, "workload-fence.json");
      const result = await fenceProtectedWorkloads({ docker: fake.docker, recordPath });
      expect(result.fenced.sort()).toEqual(["jellyfin", "vaultwarden", "worker"]);
      expect(containers.filter(c => c.name.startsWith("homeio")))
        .toEqual(expect.arrayContaining([expect.objectContaining({ policy: "unless-stopped", running: true })]));
      fake.reboot();
      expect(containers.filter(c => !c.name.startsWith("homeio")).every(c => !c.running)).toBe(true);
      // Idempotent: a second fence keeps the recorded originals, not "no".
      await fenceProtectedWorkloads({ docker: fake.docker, recordPath });
      const restored = await restoreProtectedWorkloadRestartPolicies({
        docker: fake.docker, recordPath, startWasRunning: true,
      });
      expect(restored.restored.sort()).toEqual(["jellyfin", "vaultwarden", "worker"]);
      expect(containers.find(c => c.name === "jellyfin"))
        .toMatchObject({ policy: "unless-stopped", running: true });
      expect(containers.find(c => c.name === "vaultwarden"))
        .toMatchObject({ policy: "always", running: false });
      expect(containers.find(c => c.name === "worker"))
        .toMatchObject({ policy: "on-failure", maxRetry: 5, running: true });
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it("fails closed when Docker is unreachable or an update does not take", async () => {
    const dir = await mkdtemp(join(tmpdir(), "homeio-ha-fence-"));
    try {
      const recordPath = join(dir, "workload-fence.json");
      await expect(fenceProtectedWorkloads({
        docker: async () => { throw new Error("socket missing"); }, recordPath,
      })).rejects.toThrow();
      const containers: FakeContainer[] = [
        { id: "a1", name: "jellyfin", policy: "always", running: true },
      ];
      const fake = fakeDocker(containers);
      const lying = async (path: string, options?: { method?: string; body?: unknown }) => {
        if (path.endsWith("/update")) return { statusCode: 200, body: "{}" };
        return fake.docker(path, options);
      };
      await expect(fenceProtectedWorkloads({ docker: lying, recordPath })).rejects.toThrow();
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it("fences only the named projects when scoped (quiesce), leaving other containers alone", async () => {
    const dir = await mkdtemp(join(tmpdir(), "homeio-ha-fence-"));
    try {
      const containers: FakeContainer[] = [
        { id: "a1", name: "jellyfin", project: "jellyfin", policy: "always", running: false },
        { id: "a2", name: "unmanaged", policy: "always", running: true },
      ];
      const fake = fakeDocker(containers);
      await fenceProtectedWorkloads({
        docker: fake.docker, recordPath: join(dir, "fence.json"), projects: ["jellyfin"],
      });
      expect(containers[0].policy).toBe("no");
      expect(containers[1]).toMatchObject({ policy: "always", running: true });
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});
