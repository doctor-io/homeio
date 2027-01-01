import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function loadRuntime(env: Record<string, string>) {
  vi.resetModules();
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  return import("../runtime");
}

describe("HA runtime guard", () => {
  it("disabled HA is standalone with shared writes and no state access", async () => {
    const runtime = await loadRuntime({ HOMEIO_HA_ENABLED: "false" });
    const status = await runtime.getHaStatus();
    expect(status).toMatchObject({ enabled: false, role: "standalone", sharedWrites: true });
    expect(runtime.haSharedWritesAllowed()).toBe(true);
    expect(() => runtime.assertHaSharedWriter()).not.toThrow();
    runtime.stopHaRuntimeForTests();
  });

  it("enabled but unconfigured fails closed", async () => {
    const runtime = await loadRuntime({ HOMEIO_HA_ENABLED: "true", HOMEIO_HA_STATE_DIR: "" });
    const status = await runtime.refreshHaRuntime();
    expect(status).toMatchObject({ enabled: true, configured: false, sharedWrites: false, reason: "not-configured" });
    expect(() => runtime.assertHaSharedWriter()).toThrow(/setup is not finished/);
    runtime.stopHaRuntimeForTests();
  });

  it("offers explicit setup on a fresh configured node but does not open writers", async () => {
    const root = await mkdtemp(join(tmpdir(), "homeio-ha-fresh-"));
    try {
      const runtime = await loadRuntime({ HOMEIO_HA_ENABLED: "true", HOMEIO_HA_STATE_DIR: root });
      expect(await runtime.getHaStatus()).toMatchObject({ role: "standalone", enabled: true, sharedWrites: false });
      await mkdir(join(root, "state"));
      expect(await runtime.refreshHaRuntime()).toMatchObject({ role: "unknown", sharedWrites: false });
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("disabling HA with a configured enrollment does not bypass fencing", async () => {
    const root = await mkdtemp(join(tmpdir(), "homeio-ha-disabled-"));
    try {
      const nodeId = randomUUID(), clusterId = randomUUID();
      await mkdir(join(root, "state"), { mode: 0o700 });
      await mkdir(join(root, "marker"), { mode: 0o700 });
      await writeFile(join(root, "state", "state.json"), JSON.stringify({
        version: 1, nodeId, revision: 1, role: "primary",
        membership: { clusterId, generation: 1, primaryNodeId: nodeId, members: [nodeId] }, operation: null,
      }));
      await writeFile(join(root, "marker", "enrollment.json"), JSON.stringify({
        version: 1, nodeId, clusterId, revision: 1, generation: 1,
      }));
      const runtime = await loadRuntime({ HOMEIO_HA_ENABLED: "false", HOMEIO_HA_STATE_DIR: root });
      expect(runtime.haSharedWritesAllowed()).toBe(false);
      expect(await runtime.refreshHaRuntime()).toMatchObject({ enabled: false, role: "primary", sharedWrites: false });
      expect(runtime.haSharedWritesAllowed()).toBe(false);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("standby blocks writers; single-member primary verifies ownership", async () => {
    const root = await mkdtemp(join(tmpdir(), "homeio-ha-runtime-"));
    try {
      const nodeId = randomUUID();
      const peerId = randomUUID();
      const clusterId = randomUUID();
      await mkdir(join(root, "state"), { recursive: true, mode: 0o700 });
      await mkdir(join(root, "marker"), { recursive: true, mode: 0o700 });
      const writeState = async (role: string, members: string[], primaryNodeId: string) => {
        await writeFile(join(root, "state", "state.json"), JSON.stringify({
          version: 1, nodeId, revision: 1, role,
          membership: { clusterId, generation: 1, primaryNodeId, members }, operation: null,
        }));
        await writeFile(join(root, "marker", "enrollment.json"), JSON.stringify({
          version: 1, nodeId, clusterId, revision: 1, generation: 1,
        }));
      };
      const runtime = await loadRuntime({ HOMEIO_HA_ENABLED: "true", HOMEIO_HA_STATE_DIR: root });
      await writeState("standby", [peerId, nodeId], peerId);
      expect(await runtime.refreshHaRuntime()).toMatchObject({
        role: "standby", sharedWrites: false, reason: "standby",
      });
      expect(runtime.haSharedWritesAllowed()).toBe(false);
      // Plain backup-computer message, naming the main computer from the
      // saved setup; statusCode is what API routes answer with.
      await mkdir(join(root, "config"), { recursive: true, mode: 0o700 });
      await writeFile(join(root, "config", "config.json"), JSON.stringify({
        peerEndpoint: { host: "172.28.0.5", port: 47821 },
      }));
      try {
        runtime.assertHaSharedWriter();
        expect.unreachable();
      } catch (error) {
        const roleError = error as InstanceType<typeof runtime.HaRoleError>;
        expect(roleError.statusCode).toBe(409);
        expect(roleError.code).toBe("ha_not_primary");
        expect(roleError.message).toContain("This is the backup computer");
        expect(roleError.message).toContain("main computer (172.28.0.5)");
      }
      await writeState("primary", [nodeId], nodeId);
      expect(await runtime.refreshHaRuntime()).toMatchObject({
        role: "primary", sharedWrites: true, reason: "primary-verified",
      });
      const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 16_000);
      expect(runtime.haSharedWritesAllowed()).toBe(false);
      clock.mockRestore();
      // Multi-member primary without peer verification stays blocked.
      await writeState("primary", [nodeId, peerId], nodeId);
      expect(await runtime.refreshHaRuntime()).toMatchObject({
        role: "primary", sharedWrites: false, reason: "ownership-required",
      });
      expect(await runtime.refreshHaRuntime({ verifyOwnership: async () => true }))
        .toMatchObject({ sharedWrites: true, reason: "primary-verified" });
      runtime.stopHaRuntimeForTests();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("HA runtime restart-policy fencing", () => {
  it("fences on standby, restores only once ownership is verified, and leaves standalone alone", async () => {
    const root = await mkdtemp(join(tmpdir(), "homeio-ha-fence-runtime-"));
    try {
      const nodeId = randomUUID(), peerId = randomUUID(), clusterId = randomUUID();
      await mkdir(join(root, "state"), { recursive: true, mode: 0o700 });
      await mkdir(join(root, "marker"), { recursive: true, mode: 0o700 });
      const writeState = async (role: string, primaryNodeId: string) => {
        await writeFile(join(root, "state", "state.json"), JSON.stringify({
          version: 1, nodeId, revision: 1, role,
          membership: { clusterId, generation: 1, primaryNodeId, members: [nodeId, peerId] },
          operation: null,
        }));
        await writeFile(join(root, "marker", "enrollment.json"), JSON.stringify({
          version: 1, nodeId, clusterId, revision: 1, generation: 1,
        }));
      };
      const runtime = await loadRuntime({ HOMEIO_HA_ENABLED: "true", HOMEIO_HA_STATE_DIR: root });
      const fenceWorkloads = vi.fn(async () => undefined);
      const restoreWorkloads = vi.fn(async () => undefined);
      const hooks = { fenceWorkloads, restoreWorkloads };

      await writeState("standby", peerId);
      await runtime.refreshHaRuntime(hooks);
      expect(fenceWorkloads).toHaveBeenCalledTimes(1);
      expect(restoreWorkloads).not.toHaveBeenCalled();

      // Unverified primary: still fenced, never restored.
      await writeState("primary", nodeId);
      runtime.beginHaStateTransition()();
      await runtime.refreshHaRuntime(hooks);
      expect(fenceWorkloads).toHaveBeenCalledTimes(2);
      expect(restoreWorkloads).not.toHaveBeenCalled();

      // Verified primary: restore exactly once per transition.
      runtime.beginHaStateTransition()();
      await runtime.refreshHaRuntime({ ...hooks, verifyOwnership: async () => true });
      expect(restoreWorkloads).toHaveBeenCalledTimes(1);
      expect(fenceWorkloads).toHaveBeenCalledTimes(2);
      runtime.stopHaRuntimeForTests();
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
