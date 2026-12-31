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
      expect(await service.getHaEnrollmentStatus()).toEqual({ status: "claimed", autoSetup: false });
      // Pending-peer check on the standby explains the waiting state
      // instead of a generic state conflict.
      await expect(service.pendingHaPeer()).rejects.toThrow(/active node only.*waiting for admission/);
      // Consent recovery on the standby: needs a listen address, then the
      // grant is durable and visible in enrollment status.
      await expect(service.grantHaAutoSetupConsent()).rejects.toThrow(/HOMEIO_HA_LISTEN_HOST/);
      serverEnv.HOMEIO_HA_LISTEN_HOST = "127.0.0.1";
      serverEnv.HOMEIO_HA_LISTEN_PORT = 47961;
      expect(await service.grantHaAutoSetupConsent()).toEqual({ status: "consented" });
      expect(await service.getHaEnrollmentStatus()).toEqual({ status: "claimed", autoSetup: true });
      serverEnv.HOMEIO_HA_STATE_DIR = primary;
      expect(await service.pendingHaPeer()).toMatchObject({ nodeId: joining.nodeId });
      // The primary has not recorded consent yet: that only happens after
      // a successful prepare to the standby (see recovery test below).
      expect(await service.getHaEnrollmentStatus()).toMatchObject({ status: "pending", autoSetup: false });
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

  it("recovers consent on the primary only after a successful prepare proves the standby grant", async () => {
    const root = await mkdtemp(join(tmpdir(), "homeio-ha-recovery-"));
    const standbyRoot = await mkdtemp(join(tmpdir(), "homeio-ha-recovery-standby-"));
    let listener: { close: () => Promise<void> } | undefined;
    try {
      vi.stubEnv("HOMEIO_HA_ENABLED", "true");
      vi.stubEnv("HOMEIO_HA_STATE_DIR", root);
      vi.stubEnv("HOMEIO_HA_LISTEN_HOST", "127.0.0.1");
      vi.stubEnv("HOMEIO_HA_LISTEN_PORT", "47962");
      const service = await import("../service");
      const { sign, randomUUID } = await import("node:crypto");
      const { PairingStore, pairingProofPayload } = await import("../pairing");
      const { NodeIdentityStore, inspectPeerCertificate } = await import("../node-identity");
      const { HaSetupRejectedError, startHaSetupListener } = await import("../setup-transport");
      await service.createHaCluster();
      const node = await service.provisionHaNode();
      const state = await node.stateStore.load();
      const scope = {
        clusterId: state.membership!.clusterId, primaryNodeId: state.nodeId,
        generation: state.membership!.generation,
        primaryCertificatePin: inspectPeerCertificate(node.identity.certificate, state.nodeId).pin,
      };
      // Standby paired on an older build: claim carries a certificate but
      // no setup offer (no consent, no endpoint) in the pending record.
      const standby = await new NodeIdentityStore(join(standbyRoot, "identity")).initialize(randomUUID());
      const standbyPeer = inspectPeerCertificate(standby.certificate, standby.nodeId);
      const pairing = new PairingStore(node.paths.pairing);
      const { invitation, token } = await pairing.issue(scope);
      await pairing.claim(scope, {
        invitationId: invitation.id, token, nodeId: standby.nodeId,
        publicKey: standbyPeer.publicKey, certificate: standby.certificate,
        signature: sign(null, pairingProofPayload(invitation, standby.nodeId, standbyPeer.publicKey),
          standby.privateKey).toString("base64url"),
      });
      expect(await service.getHaEnrollmentStatus()).toMatchObject({ status: "pending", autoSetup: false });

      // Missing/invalid standby IP: plain field errors, nothing recorded.
      const missing = await service.runHaAutoSetup().catch((e: unknown) => e) as
        { message: string; fields?: { field: string }[] };
      expect(missing.message).toMatch(/did not consent to automated setup/);
      expect(missing.fields?.map(f => f.field)).toContain("peerHost");
      const invalid = await service.runHaAutoSetup({ peerHost: "8.8.8.8" }).catch((e: unknown) => e) as
        { fields?: { field: string }[] };
      expect(invalid.fields?.map(f => f.field)).toContain("peerHost");

      // Standby listener present but consent NOT granted there: prepare
      // must fail with the reason and consent must not be fabricated.
      let consented = false;
      listener = await startHaSetupListener({
        endpoint: { host: "127.0.0.1", port: 47963 },
        local: standby, peerNodeId: state.nodeId,
        peerCertificate: node.identity.certificate, invitationId: invitation.id,
        handler: async () => {
          if (!consented) throw new HaSetupRejectedError("consent-required");
          return { kind: "target", measuredAt: Date.now(), preflight: {} };
        },
      });
      await expect(service.runHaAutoSetup({ peerHost: "127.0.0.1", peerPort: 47963 }))
        .rejects.toThrow(/has not allowed automated setup/);
      expect((await pairing.pending(scope))?.setup).toBeUndefined();
      expect(await service.getHaEnrollmentStatus()).toMatchObject({ status: "pending", autoSetup: false });

      // Grant on the standby: prepare now succeeds over the pinned
      // channel and consent+endpoint are recorded durably before setup
      // continues (it then stops at local preflight/config in this unit
      // environment, which is fine — recording is what is under test;
      // full admission is covered by the two-node e2e).
      consented = true;
      await service.runHaAutoSetup({ peerHost: "127.0.0.1", peerPort: 47963 }).catch(() => undefined);
      expect((await new PairingStore(node.paths.pairing).pending(scope))?.setup)
        .toEqual({ endpoint: { host: "127.0.0.1", port: 47963 }, autoSetup: true });
      expect(await service.getHaEnrollmentStatus()).toMatchObject({
        status: "pending", autoSetup: true, setupPort: 47963,
      });
    } finally {
      await listener?.close();
      await rm(root, { recursive: true, force: true });
      await rm(standbyRoot, { recursive: true, force: true });
    }
  });

  it("reads the HA log while state/audit records are busy instead of failing", async () => {
    const root = await mkdtemp(join(tmpdir(), "homeio-ha-logs-busy-"));
    try {
      vi.stubEnv("HOMEIO_HA_ENABLED", "true");
      vi.stubEnv("HOMEIO_HA_STATE_DIR", root);
      const service = await import("../service");
      const node = await service.provisionHaNode();
      await node.audit.append({ code: "pairing", result: "succeeded" });
      // Simulate concurrent writers holding both record locks: the Logs
      // poll used to fail repeatedly with "HA state: busy".
      await mkdir(join(root, "state", ".state-lock"), { mode: 0o700 });
      await mkdir(join(root, "audit", ".state-lock"), { mode: 0o700 });
      const log = await service.getHaAuditLog();
      expect(log.enabled).toBe(true);
      expect(log.notice).toBeUndefined();
      expect(log.events).toHaveLength(1);
      expect(log.events[0]).toMatchObject({ code: "pairing", result: "succeeded" });
    } finally { await rm(root, { recursive: true, force: true }); }
  });

});
