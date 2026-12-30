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
    expect(() => runtime.assertHaSharedWriter()).toThrow("not the active writer");
    runtime.stopHaRuntimeForTests();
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
      await writeState("primary", [nodeId], nodeId);
      expect(await runtime.refreshHaRuntime()).toMatchObject({
        role: "primary", sharedWrites: true, reason: "primary-verified",
      });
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
