import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { startBootstrapListener } from "../bootstrap-transport";
import { encodeJoinCode } from "../join-code";
import { JoinIntentStore } from "../join-intent";
import { inspectPeerCertificate, NodeIdentityStore } from "../node-identity";
import { PairingStore } from "../pairing";
import { newStandaloneState } from "../state";

describe("durable join-side intent", () => {
  it("persists no code or token, binds the local key and clears intent after a definite unreachable claim", async () => {
    const root = await mkdtemp(join(tmpdir(), "homeio-ha-intent-"));
    const occupied = createServer(socket => socket.destroy());
    try {
      const state = newStandaloneState();
      const local = await new NodeIdentityStore(join(root, "local")).initialize(state.nodeId);
      const primary = await new NodeIdentityStore(join(root, "primary")).initialize(randomUUID());
      const certificate = inspectPeerCertificate(primary.certificate, primary.nodeId);
      const pairing = new PairingStore(join(root, "pairing"));
      await pairing.initialize();
      const scope = { clusterId: randomUUID(), primaryNodeId: primary.nodeId, generation: 1, primaryCertificatePin: certificate.pin };
      const issued = await pairing.issue(scope);
      // Occupied test port drops TLS; no race with an unrelated local service.
      await new Promise<void>((resolve, reject) => { occupied.once("error", reject); occupied.listen(0, "127.0.0.1", resolve); });
      const address = occupied.address();
      if (!address || typeof address === "string") throw new Error("No test port");
      const code = encodeJoinCode({ ...issued, certificate: primary.certificate, endpoint: { host: "127.0.0.1", port: address.port } });
      const dir = join(root, "intent");
      const store = new JoinIntentStore(dir);
      await store.initialize();
      await expect(store.prepare(code, local, { ...state, nodeId: randomUUID() })).rejects.toMatchObject({ code: "conflict" });
      await store.prepare(code, local, state);
      expect((await store.load())?.status).toBe("prepared");
      const contents = await readFile(join(dir, "join-intent.json"), "utf8");
      expect(contents.includes(code) || contents.includes(issued.token)).toBe(false);
      await store.cancelUnsent(issued.invitation.id);
      expect(await store.load()).toBeNull();
      await store.prepare(code, local, state);
      // The occupied port drops the connection before the secure
      // handshake, so the claim definitely never reached the main
      // computer: unreachable (not outcome-unknown), and the intent is
      // discarded so the operator can fix the address and retry.
      await expect(store.claim(code, local, state)).rejects.toMatchObject({ code: "unreachable" });
      const restarted = new JoinIntentStore(dir);
      expect(await restarted.load()).toBeNull();
      await restarted.prepare(code, local, state);
      expect((await restarted.load())?.status).toBe("prepared");
      expect(await pairing.pending(scope)).toBeNull();
    } finally {
      await new Promise<void>(resolve => occupied.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    }
  });
  it("recognizes only the exact completed local claim without contacting the primary again", async () => {
    const root = await mkdtemp(join(tmpdir(), "homeio-ha-intent-success-"));
    let listener: Awaited<ReturnType<typeof startBootstrapListener>> | undefined;
    try {
      const state = newStandaloneState();
      const local = await new NodeIdentityStore(join(root, "local")).initialize(state.nodeId);
      const primary = await new NodeIdentityStore(join(root, "primary")).initialize(randomUUID());
      const primaryState = { ...newStandaloneState(), nodeId: primary.nodeId, role: "primary" as const,
        revision: 1, membership: { clusterId: randomUUID(), generation: 1, primaryNodeId: primary.nodeId, members: [primary.nodeId] } };
      const scope = { clusterId: primaryState.membership.clusterId, primaryNodeId: primary.nodeId, generation: 1,
        primaryCertificatePin: inspectPeerCertificate(primary.certificate, primary.nodeId).pin };
      const pairing = new PairingStore(join(root, "pairing"));
      await pairing.initialize();
      const issued = await pairing.issue(scope);
      const reserve = createServer();
      await new Promise<void>(resolve => reserve.listen(0, "127.0.0.1", resolve));
      const address = reserve.address();
      if (!address || typeof address === "string") throw new Error("No test port");
      const endpoint = { host: "127.0.0.1", port: address.port };
      await new Promise<void>(resolve => reserve.close(() => resolve()));
      listener = await startBootstrapListener({ endpoint, local: primary, invitation: issued.invitation,
        pairing, loadState: async () => primaryState });
      const code = encodeJoinCode({ ...issued, certificate: primary.certificate, endpoint });
      const store = new JoinIntentStore(join(root, "intent"));
      await store.initialize();
      expect(await store.alreadyClaimed(code, local, state)).toBe(false);
      await store.prepare(code, local, state);
      await store.claim(code, local, state);
      await listener.close();
      expect(await store.alreadyClaimed(code, local, state)).toBe(true);
      expect(await store.alreadyClaimed(code + "x", local, state)).toBe(false);
      expect(await pairing.enrollmentStatus(scope)).toMatchObject({ status: "pending", nodeId: local.nodeId });
    } finally {
      await listener?.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("grants automated-setup consent after pairing, durably and idempotently", async () => {
    const root = await mkdtemp(join(tmpdir(), "homeio-ha-intent-grant-"));
    let listener: Awaited<ReturnType<typeof startBootstrapListener>> | undefined;
    try {
      const state = newStandaloneState();
      const local = await new NodeIdentityStore(join(root, "local")).initialize(state.nodeId);
      const primary = await new NodeIdentityStore(join(root, "primary")).initialize(randomUUID());
      const primaryState = { ...newStandaloneState(), nodeId: primary.nodeId, role: "primary" as const,
        revision: 1, membership: { clusterId: randomUUID(), generation: 1, primaryNodeId: primary.nodeId, members: [primary.nodeId] } };
      const scope = { clusterId: primaryState.membership.clusterId, primaryNodeId: primary.nodeId, generation: 1,
        primaryCertificatePin: inspectPeerCertificate(primary.certificate, primary.nodeId).pin };
      const pairing = new PairingStore(join(root, "pairing"));
      await pairing.initialize();
      const issued = await pairing.issue(scope);
      const reserve = createServer();
      await new Promise<void>(resolve => reserve.listen(0, "127.0.0.1", resolve));
      const address = reserve.address();
      if (!address || typeof address === "string") throw new Error("No test port");
      const endpoint = { host: "127.0.0.1", port: address.port };
      await new Promise<void>(resolve => reserve.close(() => resolve()));
      listener = await startBootstrapListener({ endpoint, local: primary, invitation: issued.invitation,
        pairing, loadState: async () => primaryState });
      const code = encodeJoinCode({ ...issued, certificate: primary.certificate, endpoint });
      const dir = join(root, "intent");
      const store = new JoinIntentStore(dir);
      await store.initialize();
      // No pairing yet, then only prepared: consent cannot be granted.
      await expect(store.grantAutoSetup()).rejects.toMatchObject({ code: "conflict" });
      await store.prepare(code, local, state);
      await expect(store.grantAutoSetup()).rejects.toMatchObject({ code: "conflict" });
      // Claim without consent (older build), then grant afterwards.
      await store.claim(code, local, state, { endpoint: { host: "127.0.0.1", port: 47821 }, autoSetup: false });
      await listener.close();
      expect((await store.load())?.autoSetup).toBe(false);
      const granted = await store.grantAutoSetup();
      expect(granted).toMatchObject({ status: "claimed", autoSetup: true, invitationId: issued.invitation.id });
      // Durable across restart and idempotent.
      const restarted = new JoinIntentStore(dir);
      expect((await restarted.load())?.autoSetup).toBe(true);
      await expect(restarted.grantAutoSetup()).resolves.toMatchObject({ autoSetup: true });
      // Stale-subnet reconciliation: join-time endpoint (old subnet) is
      // replaced by the pinned primary's current endpoint; wrong
      // invitation/primary cannot move it.
      const moved = await restarted.reconcilePrimaryEndpoint(
        issued.invitation.id, primary.nodeId, { host: "172.28.0.5", port: 47821 },
      );
      expect(moved.endpoint).toEqual({ host: "172.28.0.5", port: 47821 });
      expect((await new JoinIntentStore(dir).load())?.endpoint.host).toBe("172.28.0.5");
      await expect(restarted.reconcilePrimaryEndpoint(
        randomUUID(), primary.nodeId, { host: "172.28.0.9", port: 47821 },
      )).rejects.toMatchObject({ code: "conflict" });
      expect((await restarted.load())?.endpoint.host).toBe("172.28.0.5");
    } finally {
      await listener?.close();
      await rm(root, { recursive: true, force: true });
    }
  });

});
