import { access, mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("HA enrollment service", () => {
  it("does not provision HA records on config read or reinitialize over enrollment evidence", async () => {
    const root = await mkdtemp(join(tmpdir(), "homeio-ha-service-"));
    try {
      vi.stubEnv("HOMEIO_HA_ENABLED", "true");
      vi.stubEnv("HOMEIO_HA_STATE_DIR", root);
      const service = await import("../service");
      expect(await service.getHaConfig()).toBeNull();
      expect(await service.getHaEnrollmentStatus()).toEqual({ status: "none" });
      await expect(access(join(root, "state"))).rejects.toThrow();
      await mkdir(join(root, "marker"), { mode: 0o700 });
      await expect(service.provisionHaNode()).rejects.toThrow("conflict");
      await expect(access(join(root, "state"))).rejects.toThrow();
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it("refuses promotion before modifying ownership or stopping workloads", async () => {
    const root = await mkdtemp(join(tmpdir(), "homeio-ha-disabled-transfer-"));
    try {
      vi.stubEnv("HOMEIO_HA_ENABLED", "true");
      vi.stubEnv("HOMEIO_HA_STATE_DIR", root);
      const service = await import("../service");
      await expect(service.runHaSwitchover("switchover")).rejects.toBeInstanceOf(service.HaActivationUnavailableError);
      await expect(service.runHaSwitchover("failback")).rejects.toBeInstanceOf(service.HaActivationUnavailableError);
      await expect(access(join(root, "state"))).rejects.toThrow();
    } finally { await rm(root, { recursive: true, force: true }); }
  });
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
      expect(await service.getHaEnrollmentStatus()).toEqual({ status: "issued", invitationId: issued.invitationId, expiresAt: issued.expiresAt });
      runtime.stopHaRuntimeForTests();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  it("reports the provisioned joining identity immediately after a real claim", async () => {
    const primary = await mkdtemp(join(tmpdir(), "homeio-ha-pair-primary-"));
    const standby = await mkdtemp(join(tmpdir(), "homeio-ha-pair-standby-"));
    const reserve = createServer();
    vi.stubEnv("HOMEIO_HA_ENABLED", "true");
    vi.stubEnv("HOMEIO_HA_STATE_DIR", primary);
    const service = await import("../service");
    const runtime = await import("../runtime");
    const { serverEnv } = await import("@/lib/server/env");
    try {
      await service.createHaCluster();
      await new Promise<void>(resolve => reserve.listen(0, "127.0.0.1", resolve));
      const address = reserve.address();
      if (!address || typeof address === "string") throw new Error("No test port");
      await new Promise<void>(resolve => reserve.close(() => resolve()));
      const issued = await service.issueHaJoinCode({ host: "127.0.0.1", port: address.port });
      serverEnv.HOMEIO_HA_STATE_DIR = standby;
      runtime.stopHaRuntimeForTests();
      expect(await runtime.getHaStatus()).toMatchObject({ role: "standalone", nodeId: null });
      serverEnv.HOMEIO_HA_DOCKER_API = "1.45";
      serverEnv.HOMEIO_HA_MIN_FREE_GIB = 0;
      expect(await service.claimHaJoinCode(issued.code)).toEqual({ status: "claimed" });
      const joining = await runtime.getHaStatus();
      expect(joining).toMatchObject({ role: "standalone", sharedWrites: false, nodeId: expect.any(String) });
      expect(await service.getHaEnrollmentStatus()).toEqual({ status: "claimed" });
      serverEnv.HOMEIO_HA_STATE_DIR = primary;
      expect(await service.pendingHaPeer()).toMatchObject({ nodeId: joining.nodeId });
    } finally {
      runtime.stopHaRuntimeForTests();
      if (reserve.listening) await new Promise<void>(resolve => reserve.close(() => resolve()));
      await rm(primary, { recursive: true, force: true });
      await rm(standby, { recursive: true, force: true });
    }
  });

  it("releases the exact undelivered invitation if the listener cannot bind", async () => {
    const root = await mkdtemp(join(tmpdir(), "homeio-ha-listener-"));
    const occupied = createServer();
    try {
      vi.stubEnv("HOMEIO_HA_ENABLED", "true");
      vi.stubEnv("HOMEIO_HA_STATE_DIR", root);
      const service = await import("../service");
      await service.createHaCluster();
      await new Promise<void>(resolve => occupied.listen(0, "127.0.0.1", resolve));
      const address = occupied.address();
      if (!address || typeof address === "string") throw new Error("No test port");
      await expect(service.issueHaJoinCode({ host: "127.0.0.1", port: address.port })).rejects.toThrow();
      expect(await service.getHaEnrollmentStatus()).toEqual({ status: "none" });
    } finally {
      await new Promise<void>(resolve => occupied.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    }
  });


  it("gates join codes by role and surfaces field-level config errors", async () => {
    const root = await mkdtemp(join(tmpdir(), "homeio-ha-gates-"));
    try {
      vi.stubEnv("HOMEIO_HA_ENABLED", "true");
      vi.stubEnv("HOMEIO_HA_STATE_DIR", root);
      const service = await import("../service");
      await service.provisionHaNode();
      await expect(service.issueHaJoinCode({ host: "127.0.0.1", port: 47821 }))
        .rejects.toThrow(/Create the cluster on this node first/);
      const err = await service.buildAndSaveHaConfig({
        peerEndpoint: { host: "8.8.8.8", port: 47821 },
        localEndpoint: { host: "127.0.0.1", port: 47821 },
        peerNodeId: "not-a-uuid",
        filesRoot: "relative/path",
        stagingRoot: "/tmp/ha-staging-test",
        planDigest: "short",
      }).catch((e: unknown) => e) as { fields?: { field: string }[] };
      expect(err.fields?.map((f) => f.field)).toEqual(
        expect.arrayContaining(["peerEndpoint", "peerNodeId", "filesRoot", "planDigest"]),
      );
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("leave/reset works from standalone-pending and single-member primary, archiving records", async () => {
    const root = await mkdtemp(join(tmpdir(), "homeio-ha-leave-"));
    try {
      vi.stubEnv("HOMEIO_HA_ENABLED", "true");
      vi.stubEnv("HOMEIO_HA_STATE_DIR", root);
      const service = await import("../service");
      const { readdir } = await import("node:fs/promises");
      await service.createHaCluster();
      const dissolved = await service.resetHaEnrollment();
      expect(dissolved).toEqual({ reset: true, previousRole: "primary" });
      const entries = await readdir(root);
      expect(entries.some((e) => e.startsWith("reset-"))).toBe(true);
      const node = await service.provisionHaNode();
      expect(node.state.role).toBe("standalone");
      // Dual-primary recovery: create again, reset again, then it can join.
      await service.createHaCluster();
      expect(await service.resetHaEnrollment()).toEqual({ reset: true, previousRole: "primary" });
      expect((await service.provisionHaNode()).state.role).toBe("standalone");
    } finally { await rm(root, { recursive: true, force: true }); }
  });

});
