import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { request } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { claimJoinCode, startBootstrapListener } from "../bootstrap-transport";
import { encodeJoinCode } from "../join-code";
import { JoinIntentStore } from "../join-intent";
import { inspectPeerCertificate, NodeIdentityStore, nodeTlsName } from "../node-identity";
import { PairingStore } from "../pairing";
import { newStandaloneState } from "../state";

async function availablePort() {
  const server = createServer();
  try {
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No test port");
    return address.port;
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
}

describe("bounded private bootstrap transport", () => {
  it("claims over a pinned HTTPS connection, exposes no other routes, and binds the provisional certificate", async () => {
    const root = await mkdtemp(join(tmpdir(), "homeio-ha-bootstrap-"));
    try {
      const initial = newStandaloneState();
      const primary = await new NodeIdentityStore(join(root, "primary")).initialize(initial.nodeId);
      const standby = await new NodeIdentityStore(join(root, "standby")).initialize(randomUUID());
      const primaryCert = inspectPeerCertificate(primary.certificate, primary.nodeId);
      const scope = { clusterId: randomUUID(), primaryNodeId: primary.nodeId, generation: 1, primaryCertificatePin: primaryCert.pin };
      let state = { ...initial, role: "primary" as const, revision: 1,
        membership: { clusterId: scope.clusterId, primaryNodeId: primary.nodeId, generation: 1, members: [primary.nodeId] } };
      const pairing = new PairingStore(join(root, "pairing"));
      await pairing.initialize();
      const issued = await pairing.issue(scope);
      const endpoint = { host: "127.0.0.1", port: await availablePort() };
      const listener = await startBootstrapListener({ endpoint, local: primary, invitation: issued.invitation, pairing, loadState: async () => state });
      try {
        const status = (path: string, method: string, body: string) => new Promise<number>((resolve, reject) => {
          const req = request({ host: endpoint.host, port: endpoint.port, path, method, servername: nodeTlsName(primary.nodeId),
            ca: primary.certificate, rejectUnauthorized: true, agent: false,
            headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } }, res => {
            res.resume();
            res.once("end", () => resolve(res.statusCode ?? 0));
          });
          req.once("error", reject);
          req.end(body);
        });
        expect(await status("/anything", "POST", "{}")).toBe(404);
        expect(await status("/ha/v1/claim?token=not-a-real-token", "POST", "{}")).toBe(404);
        expect(await status("/ha/v1/claim", "POST", "a".repeat(4100))).toBe(409);
        expect(await status("/ha/v1/claim", "POST", "{}")).toBe(409);
        expect(await pairing.pending(scope)).toBeNull();
        const code = encodeJoinCode({ ...issued, endpoint, certificate: primary.certificate });
        await expect(claimJoinCode(code, primary)).rejects.toMatchObject({ code: "rejected" });
        // Stale membership fails closed even though the listener was opened by
        // the former primary generation. Restore the disposable test snapshot
        // only to verify a valid request without issuing another token.
        state = { ...state, membership: { ...state.membership, generation: 2 } };
        await expect(claimJoinCode(code, standby)).rejects.toMatchObject({ code: "rejected" });
        expect(await pairing.pending(scope)).toBeNull();
        state = { ...state, membership: { ...state.membership, generation: 1 } };
        const intent = new JoinIntentStore(join(root, "intent"));
        const standalone = { ...newStandaloneState(), nodeId: standby.nodeId };
        await intent.initialize();
        await intent.prepare(code, standby, standalone);
        await intent.claim(code, standby, standalone);
        expect((await new JoinIntentStore(join(root, "intent")).load())?.status).toBe("claimed");
        await expect(intent.claim(code, standby, standalone)).rejects.toMatchObject({ code: "conflict" });
        const pending = await new PairingStore(join(root, "pairing")).pending(scope);
        expect(pending?.nodeId).toBe(standby.nodeId);
        expect(pending?.certificate).toBe(standby.certificate);
        expect(await pairing.activeTrust(state)).toEqual([]);
        await expect(pairing.claim(scope, {})).rejects.toMatchObject({ code: "invalid" });
      } finally { await listener.close(); }
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
