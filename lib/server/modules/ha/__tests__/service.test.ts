import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("HA enrollment service", () => {
  it("provisions a node, creates a cluster and issues a join code", async () => {
    const root = await mkdtemp(join(tmpdir(), "homeio-ha-service-"));
    try {
      vi.stubEnv("HOMEIO_HA_ENABLED", "true");
      vi.stubEnv("HOMEIO_HA_STATE_DIR", root);
      const service = await import("../service");
      const runtime = await import("../runtime");
      const node = await service.provisionHaNode();
      expect(node.state.role).toBe("standalone");
      const created = await service.createHaCluster();
      expect(created).toMatchObject({ role: "primary", membership: { generation: 1 } });
      expect(created.membership?.members).toEqual([created.nodeId]);
      await expect(service.createHaCluster()).rejects.toThrow("conflict");
      const status = await runtime.refreshHaRuntime();
      expect(status).toMatchObject({ role: "primary", sharedWrites: true, reason: "primary-verified" });
      const issued = await service.issueHaJoinCode({ host: "127.0.0.1", port: 47821 });
      expect(issued.code.startsWith("homeio-ha-v1.")).toBe(true);
      expect(issued.expiresAt).toBeGreaterThan(Date.now());
      expect(await service.pendingHaPeer()).toBeNull();
      runtime.stopHaRuntimeForTests();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
